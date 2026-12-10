import DMSpec

// Shapes the layout engine works with (port of src/dashboard/layout/types.ts). Everything is in
// canvas pixels, origin top left.

public struct Size: Hashable, Sendable {
    public var width: Double
    public var height: Double

    public init(width: Double, height: Double) {
        self.width = width
        self.height = height
    }
}

public struct Point: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct Rect: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public init(origin: Point = Point(x: 0, y: 0), size: Size) {
        self.init(x: origin.x, y: origin.y, width: size.width, height: size.height)
    }

    /// Half open, like the web: the left and top edges are inside, the right and bottom are not
    public func contains(_ point: Point) -> Bool {
        point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
    }
}

/// One drawn tile: a sheet, text, blank, legend or filter card
public struct SolvedZone: Hashable, Sendable {
    public var nodeId: Id
    public var item: DashboardItem
    public var rect: Rect
    /// 0 for tiled zones. Floating zones count up from 1 in list order, later on top.
    public var z: Int
    public var floating: Bool
    /// How many containers sit above it (the tiled root's children are at depth 1)
    public var depth: Int
    public var parentId: Id?

    public init(
        nodeId: Id, item: DashboardItem, rect: Rect, z: Int, floating: Bool, depth: Int,
        parentId: Id? = nil
    ) {
        self.nodeId = nodeId
        self.item = item
        self.rect = rect
        self.z = z
        self.floating = floating
        self.depth = depth
        self.parentId = parentId
    }
}

/// A child of a solved container with its length along the container's direction
public struct SolvedChild: Hashable, Sendable {
    public var nodeId: Id
    public var length: Double

    public init(nodeId: Id, length: Double) {
        self.nodeId = nodeId
        self.length = length
    }
}

/// A container in the solved tree, kept for drop targets and the split handles
public struct SolvedContainer: Hashable, Sendable {
    public var nodeId: Id
    public var direction: LayoutDirection
    public var rect: Rect
    public var z: Int
    public var floating: Bool
    public var depth: Int
    public var parentId: Id?
    /// Its children in order, with their length along `direction`
    public var children: [SolvedChild]

    public init(
        nodeId: Id, direction: LayoutDirection, rect: Rect, z: Int, floating: Bool, depth: Int,
        parentId: Id?, children: [SolvedChild]
    ) {
        self.nodeId = nodeId
        self.direction = direction
        self.rect = rect
        self.z = z
        self.floating = floating
        self.depth = depth
        self.parentId = parentId
        self.children = children
    }
}

public struct SolvedLayout: Hashable, Sendable {
    /// The canvas size after the size mode and the minimum sizes were applied
    public var canvas: Size
    /// Tiled zones first, then floating ones bottom to top
    public var zones: [SolvedZone]
    public var containers: [SolvedContainer]

    public init(canvas: Size, zones: [SolvedZone], containers: [SolvedContainer]) {
        self.canvas = canvas
        self.zones = zones
        self.containers = containers
    }
}

/// Which side of a tile a new tile takes. `fill` only applies to an empty container.
public enum DropEdge: String, Hashable, Sendable {
    case left, right, top, bottom, fill
}

public struct TiledDropTarget: Hashable, Sendable {
    public var nodeId: Id
    public var edge: DropEdge

    public init(nodeId: Id, edge: DropEdge) {
        self.nodeId = nodeId
        self.edge = edge
    }
}
