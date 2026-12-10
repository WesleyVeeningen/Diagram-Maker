import DMCore
import DMDashboard
import DMSpec

// The shapes the dashboard editor works with besides the layout engine's own (port of the types
// in src/ui/dashboard/DashboardCanvas.tsx and dragState.ts). Everything is in canvas pixels.

/// One tile of one dashboard: what a tile's own view of a sheet is keyed by
nonisolated public struct TileRef: Hashable, Sendable {
    public var dashboardId: Id
    public var nodeId: Id

    public init(dashboardId: Id, nodeId: Id) {
        self.dashboardId = dashboardId
        self.nodeId = nodeId
    }
}

/// A view of a sheet: the sheet's own (`tile == nil`), or one tile's
nonisolated struct ViewKey: Hashable {
    var sheetId: Id
    var tile: TileRef?
}

/// What a drop over the canvas would do right now: the exact rectangle the tile will take
nonisolated public enum DropPlan: Hashable, Sendable {
    /// Split this tile on that side. `rect` is where the dropped tile lands once the layout is
    /// solved again, its neighbours already moved aside.
    case tiled(TiledDropTarget, rect: Rect)
    /// A floating tile, centred on the pointer and kept on the canvas
    case floating(rect: Rect)

    public var rect: Rect {
        switch self {
        case .tiled(_, let rect), .floating(let rect): rect
        }
    }

    public var target: TiledDropTarget? {
        if case .tiled(let target, _) = self { return target }
        return nil
    }
}

/// A sheet, object or tile being dragged over the dashboard. Ephemeral: never in the workbook or
/// the undo history.
nonisolated public struct DashboardDrag: Hashable, Sendable {
    public var subject: DropSubject
    /// Shown on the ghost and in the undo label
    public var label: String
    /// The pointer on the canvas, or nil while it is outside it
    public var point: Point?
    /// Shift flips tiled and floating for this one drop (dashboards-sharing.md §1.2)
    public var shift: Bool
}

/// The seam between two neighbours of a container, where dragging resizes them
nonisolated public struct Splitter: Hashable, Sendable, Identifiable {
    public var containerId: Id
    /// The seam after child `index`
    public var index: Int
    /// The container runs left to right, so the seam is vertical and moves sideways
    public var horizontal: Bool
    public var floating: Bool
    public var z: Int
    /// Where the seam is along the container: x for a horizontal container, y for a vertical one
    public var position: Double
    /// The hit area round the seam
    public var rect: Rect

    public var id: String { "\(containerId.string)-\(index)" }

    /// Hit area width round a seam, in pixels
    public static let hitWidth = 8.0
}

/// A handle on the selected floating tile: its sides and corners
nonisolated public enum ResizeHandle: String, CaseIterable, Hashable, Sendable {
    case nw, n, ne, e, se, s, sw, w

    /// The smallest floating tile a resize allows
    public static let minimum = 24.0

    /// `rect` after dragging this handle by `delta`. The opposite side stays put.
    public func resized(_ rect: Rect, by delta: Point) -> Rect {
        var out = rect
        let name = rawValue
        if name.contains("e") { out.width = max(Self.minimum, rect.width + delta.x) }
        if name.contains("s") { out.height = max(Self.minimum, rect.height + delta.y) }
        if name.contains("w") {
            out.width = max(Self.minimum, rect.width - delta.x)
            out.x = rect.x + rect.width - out.width
        }
        if name.contains("n") {
            out.height = max(Self.minimum, rect.height - delta.y)
            out.y = rect.y + rect.height - out.height
        }
        return out
    }
}

/// What kind of thing a pane entry adds, for its icon
nonisolated public enum PaneEntryKind: Hashable, Sendable {
    case sheet, text, image, blank, legend, filter
}

/// A sheet or object in the dashboard pane: drag it onto the canvas, or double-click it
nonisolated public struct PaneEntry: Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: PaneEntryKind
    public var label: String
    /// Nil when it can't be added yet; `reason` says why
    public var item: DashboardItem?
    public var reason: String?
}

/// A short name for a tile, for the pane, the undo labels and VoiceOver (port of `zoneLabel`)
nonisolated public func tileName(_ item: DashboardItem, _ workbook: Workbook) -> String {
    switch item {
    case .sheet(let sheet): findSheet(workbook, sheet.sheetId)?.name.string ?? "Sheet"
    case .text: "Text"
    case .blank: "Blank"
    case .legend: "Legend"
    case .filterCard: "Filter"
    case .parameterControl: "Parameter"
    case .image: "Image"
    case .webPage: "Web Page"
    case .navigation(_, let label): label.isBlank ? "Navigation" : label.string
    }
}

/// The sheet a tile draws from, if it draws one: a sheet tile, or a legend of one
nonisolated func tileSheetId(_ item: DashboardItem) -> Id? {
    switch item {
    case .sheet(let sheet): sheet.sheetId
    case .legend(let legend): legend.sheetId
    default: nil
    }
}
