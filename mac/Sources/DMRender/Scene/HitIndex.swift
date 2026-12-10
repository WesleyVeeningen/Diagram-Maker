import DMSpec
import Foundation

// Hit testing: a uniform grid over mark bounds, built once per scene. Hover is a lookup, not a
// scan, and never touches the query or the layout (docs/mac/architecture.md §7.3). The same
// rules as src/render/hit.ts, with a grid in place of d3's quadtree.

public enum Hit: Hashable, Sendable {
    case mark(MarkRef)
    case header(HeaderKey)
    case axis(AxisId)
}

public struct HitIndex: Sendable {
    /// Points (dots, glyphs, line vertices) are small, so they catch the pointer from nearby.
    private static let pointReach = 10.0
    private static let areaReach = 1.0
    private static let cellSize = 32.0

    private struct Item: Sendable {
        var ref: MarkRef
        var bounds: Rect
        var isPoint: Bool
    }

    private let items: [Item]
    private let headers: [SceneHeader]
    private let axes: [SceneAxis]
    private let columns: Int
    private let rows: Int
    private let originX: Double
    private let originY: Double
    /// Item indices per cell, in a flat array indexed by `cell`
    private let cells: [[Int32]]

    public init(_ scene: Scene) {
        var items: [Item] = []
        items.reserveCapacity(scene.markCount)
        var minX = Double.infinity
        var minY = Double.infinity
        var maxX = -Double.infinity
        var maxY = -Double.infinity
        let reach = Self.pointReach
        for (b, batch) in scene.marks.enumerated() {
            for i in 0..<batch.count {
                let bounds = batch.bounds(at: i)
                let isPoint: Bool
                switch batch.kind {
                case .point, .circle, .symbol: isPoint = true
                case .rect: isPoint = bounds.width <= 16 && bounds.height <= 16
                case .text: isPoint = false
                }
                items.append(
                    Item(
                        ref: MarkRef(id: batch.firstID + i, batch: b, index: i), bounds: bounds,
                        isPoint: isPoint))
                minX = min(minX, bounds.x - reach)
                minY = min(minY, bounds.y - reach)
                maxX = max(maxX, bounds.maxX + reach)
                maxY = max(maxY, bounds.maxY + reach)
            }
        }
        if items.isEmpty {
            minX = 0
            minY = 0
            maxX = 1
            maxY = 1
        }
        let width = max(1, maxX - minX)
        let height = max(1, maxY - minY)
        // Keep the grid to a sane size for huge canvases
        let size = max(Self.cellSize, (width * height / 250_000).squareRoot())
        let columns = max(1, Int((width / size).rounded(.up)))
        let rows = max(1, Int((height / size).rounded(.up)))
        var cells = [[Int32]](repeating: [], count: columns * rows)
        for (n, item) in items.enumerated() {
            let b = item.bounds
            let c0 = Self.clamp(Int(((b.x - reach - minX) / size).rounded(.down)), columns)
            let c1 = Self.clamp(Int(((b.maxX + reach - minX) / size).rounded(.down)), columns)
            let r0 = Self.clamp(Int(((b.y - reach - minY) / size).rounded(.down)), rows)
            let r1 = Self.clamp(Int(((b.maxY + reach - minY) / size).rounded(.down)), rows)
            for r in r0...r1 {
                for c in c0...c1 { cells[r * columns + c].append(Int32(n)) }
            }
        }
        self.items = items
        self.headers = scene.headers
        self.axes = scene.axes
        self.columns = columns
        self.rows = rows
        self.originX = minX
        self.originY = minY
        self.cells = cells
        self.cell = size
    }

    private let cell: Double

    private static func clamp(_ v: Int, _ n: Int) -> Int { max(0, min(n - 1, v)) }

    /// What is under a point: a mark, else a header, else an axis.
    public func hitTest(x: Double, y: Double) -> Hit? {
        hitTest(x: x, y: y, skipping: nil)
    }

    /// What is under a point, passing over the marks `skipping` says are not there (hidden
    /// ones): a hidden mark never catches the pointer from a visible one under it.
    public func hitTest(x: Double, y: Double, skipping: ((MarkRef) -> Bool)?) -> Hit? {
        let reach = Self.pointReach
        var best: Item?
        var bestScore = Double.infinity
        if x >= originX, y >= originY {
            let c = Int(((x - originX) / cell).rounded(.down))
            let r = Int(((y - originY) / cell).rounded(.down))
            if c < columns, r < rows {
                for n in cells[r * columns + c] {
                    let item = items[Int(n)]
                    if let skipping, skipping(item.ref) { continue }
                    let b = item.bounds
                    // Candidates are marks whose bounds, grown by the reach, hold the point
                    guard
                        b.x - reach <= x, b.maxX + reach >= x, b.y - reach <= y, b.maxY + reach >= y
                    else { continue }
                    let inside = b.contains(x: x, y: y)
                    let score: Double
                    if item.isPoint {
                        let cx = b.x + b.width / 2
                        let cy = b.y + b.height / 2
                        let dist = hypot(x - cx, y - cy)
                        if !inside && dist > reach + max(b.width, b.height) / 2 { continue }
                        score = dist
                    } else {
                        let dx = max(b.x - x, 0, x - b.maxX)
                        let dy = max(b.y - y, 0, y - b.maxY)
                        if dx > Self.areaReach || dy > Self.areaReach { continue }
                        // Inside an area mark wins over a near miss; smaller marks win ties.
                        score = inside ? -1 / (1 + b.width * b.height) : reach + hypot(dx, dy)
                    }
                    if score < bestScore || (score == bestScore && item.ref.id < best!.ref.id) {
                        bestScore = score
                        best = item
                    }
                }
            }
        }
        if let best { return .mark(best.ref) }
        for h in headers where h.rect.contains(x: x, y: y) { return .header(h.key) }
        for a in axes where a.rect.contains(x: x, y: y) { return .axis(a.id) }
        return nil
    }

    public func hitTest(_ point: Point) -> Hit? {
        hitTest(x: point.x, y: point.y)
    }

    /// The marks whose bounds touch a rectangle, in id order
    public func hitRect(_ rect: Rect) -> [MarkRef] {
        guard !items.isEmpty else { return [] }
        let c0 = Self.clamp(Int(((rect.x - originX) / cell).rounded(.down)), columns)
        let c1 = Self.clamp(Int(((rect.maxX - originX) / cell).rounded(.down)), columns)
        let r0 = Self.clamp(Int(((rect.y - originY) / cell).rounded(.down)), rows)
        let r1 = Self.clamp(Int(((rect.maxY - originY) / cell).rounded(.down)), rows)
        var seen = Set<Int32>()
        var out: [MarkRef] = []
        for r in r0...r1 {
            for c in c0...c1 {
                for n in cells[r * columns + c] where seen.insert(n).inserted {
                    let b = items[Int(n)].bounds
                    if b.x <= rect.maxX, b.maxX >= rect.x, b.y <= rect.maxY, b.maxY >= rect.y {
                        out.append(items[Int(n)].ref)
                    }
                }
            }
        }
        return out.sorted { $0.id < $1.id }
    }
}
