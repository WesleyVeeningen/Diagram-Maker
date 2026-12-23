import CoreGraphics
import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation
import Observation

/// Where a sheet's view is (port of `ViewState` in src/ui/canvas/pipeline.ts)
public enum ViewPhase: Hashable, Sendable {
    /// Nothing on the shelves, so nothing to query
    case idle
    /// A query is running. The last good scene stays on screen.
    case loading
    /// `scene` is the sheet as it is now
    case ready
    /// The sheet doesn't compile, its data isn't loaded or DuckDB said no. The last good scene
    /// stays on screen, with the diagnostics.
    case failed(String)
}

/// What each stage of the last run took. `query` includes turning the result into columns.
public struct StageTimings: Hashable, Sendable {
    public var compile: Duration
    public var query: Duration
    public var assemble: Duration
    public var scene: Duration
    /// The rows came from the result cache: no query ran
    public var cached: Bool

    public var total: Duration { compile + query + assemble + scene }

    public var summary: String {
        func ms(_ duration: Duration) -> String {
            String(format: "%.2f ms", duration.milliseconds)
        }
        return
            "compile \(ms(compile)), query \(cached ? "cached" : ms(query)), assemble \(ms(assemble)), scene \(ms(scene)), total \(ms(total))"
    }
}

/// The size and appearance a sheet is drawn at. Changing it rebuilds the scene and nothing else.
public struct Viewport: Hashable, Sendable {
    public var width: Double
    public var height: Double
    public var dark: Bool

    public init(width: Double, height: Double, dark: Bool = false) {
        self.width = width
        self.height = height
        self.dark = dark
    }
}

/// The compiler's and query's part of a view: everything the scene is built from except the size
struct PreparedView: Sendable {
    var compiled: CompiledView
    var grid: DMCompiler.PaneGrid
    /// Totals placed and axes widened for the analytics (DMRender/Analytics)
    var input: RenderInput
    var analytics = AnalyticsResult()
}

/// One sheet's view: the state the chart draws from. Its pipeline lives in `WorkbookSession`,
/// the one owner of compile → query → assemble → scene; this object only holds the outcome.
///
/// Observers that draw watch `scene` and `contentRevision` for the marks and `selection` for the
/// overlay, so a hover or a selection never rebuilds the scene.
@Observable
public final class SheetView {
    public let sheetId: Id
    /// The dashboard tile this view draws, or nil for the sheet's own view
    public let tile: TileRef?
    public internal(set) var phase: ViewPhase = .idle
    /// Compile errors and warnings, the layout's warnings
    public internal(set) var diagnostics: [Diagnostic] = []
    /// The scene on screen: the last good one while loading or failed
    public internal(set) var scene: DMRender.Scene?
    /// The reference lines, bands and trend lines drawn in `scene`, for hover (`hitAnnotation`)
    public internal(set) var annotations: [SceneAnnotation] = []
    /// Goes up when the scene shows other data, not when it was only rebuilt for a new size.
    /// A chart crossfades on this, never on a resize.
    public internal(set) var contentRevision = 0
    /// Stage timings of the run that made the scene on screen
    public internal(set) var timings: StageTimings?
    public internal(set) var viewport: Viewport
    /// Selected marks by key, so a selection survives a requery
    public var selection: [MarkKey] = []

    /// Every update is a new revision; only the latest may show its answer
    @ObservationIgnored var revision = 0
    @ObservationIgnored var task: Task<Void, Never>?
    @ObservationIgnored var prepared: PreparedView?
    @ObservationIgnored var lastInput: PipelineInput?
    @ObservationIgnored private var hitIndexCache: (scene: Int, index: HitIndex)?
    @ObservationIgnored var sceneSerial = 0

    init(sheetId: Id, tile: TileRef? = nil, viewport: Viewport) {
        self.sheetId = sheetId
        self.tile = tile
        self.viewport = viewport
    }

    /// The mark type the view resolved to (Automatic is never shown here)
    public var markType: RenderMarkType? { prepared?.input.encoding.markType }

    /// The pill captions of the query's columns and the rows, for "View data" and the tests
    public var marks: MarkTable? { prepared?.grid.marks }

    /// The query's columns: which field and aggregation each result column holds
    public var columns: [QueryColumn] { prepared?.compiled.plan.columns ?? [] }

    /// What the scene was built from, totals placed and axes widened: the Analytics pane reads
    /// the view's axes and marks from it
    public var renderInput: RenderInput? { prepared?.input }

    /// Hover is a lookup in this grid, built once per scene
    public var hitIndex: HitIndex? {
        guard let scene else { return nil }
        if let cached = hitIndexCache, cached.scene == sceneSerial { return cached.index }
        let index = HitIndex(scene)
        hitIndexCache = (sceneSerial, index)
        return index
    }

    /// Waits until the running query, if any, has answered or was replaced, and returns the
    /// phase it left
    @discardableResult
    public func settled() async -> ViewPhase {
        while let task {
            await task.value
            if self.task == task { self.task = nil }
        }
        return phase
    }

    /// Every mark in the scene with its values by caption ("Region", "SUM(Sales)") and where it
    /// was drawn: what the chart shows, read back for "View data", VoiceOver and the tests
    public func drawnMarks() -> [DrawnMark] {
        guard let scene, let prepared else { return [] }
        let table = prepared.grid.marks
        var captions: [String: String] = [:]
        for column in prepared.compiled.plan.columns { captions[column.name] = column.caption }
        var out: [DrawnMark] = []
        out.reserveCapacity(scene.markCount)
        for batch in scene.marks {
            for i in 0..<batch.count {
                let row = Int(batch.row[i])
                var values: [String: Scalar] = [:]
                // Total rows (analytics) come after the table's own rows
                let totalRow = row < table.rowCount ? nil : prepared.input.rows[row]
                for column in table.columns {
                    values[captions[column.name] ?? column.name] =
                        totalRow.map { $0[column.name] ?? .null } ?? column.scalar(at: row)
                }
                out.append(
                    DrawnMark(
                        key: batch.key[i], kind: batch.kind, values: values,
                        bounds: batch.bounds(at: i)))
            }
        }
        return out
    }

    /// The scene as a bitmap, headless: no window, no AppKit
    public func image(scale: Double = 2) -> CGImage? {
        guard let scene else { return nil }
        return renderImage(scene, scale: scale, interaction: InteractionState(selection: selection))
    }
}

/// One mark as drawn
public struct DrawnMark: Sendable {
    public var key: MarkKey
    public var kind: MarkBatch.Kind
    /// The mark's row, by column caption
    public var values: [String: Scalar]
    public var bounds: Rect
}

/// What a pipeline run reads. A change to anything else (another sheet, the active tab) leaves
/// the view alone.
struct PipelineInput: Equatable {
    var sheet: Sheet
    var dataSource: DataSource?
    var generation: Int?
    var parameters: [Parameter]
}

extension Duration {
    /// In milliseconds, for timings and logs
    public var milliseconds: Double {
        Double(components.seconds) * 1000 + Double(components.attoseconds) / 1e15
    }
}
