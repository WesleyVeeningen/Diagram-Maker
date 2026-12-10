import DMCore
import DMSpec

// Where a drag over the canvas would land: which tile gets split and on which side, and the
// rectangle the new tile will take (port of src/dashboard/layout/hit.ts). Pure, so the drop
// indicator and the drop itself can't disagree.

/// Within this many pixels of the canvas edge, a drop spans the whole side of the dashboard
public let outerBand = 14.0

/// The side of a rectangle a point is closest to, by the diagonals: the rectangle is cut into
/// four triangles, one per side
public func edgeAt(_ rect: Rect, _ point: Point) -> DropEdge {
    let dx = (point.x - (rect.x + rect.width / 2)) / max(1, rect.width / 2)
    let dy = (point.y - (rect.y + rect.height / 2)) / max(1, rect.height / 2)
    if abs(dx) > abs(dy) { return dx < 0 ? .left : .right }
    return dy < 0 ? .top : .bottom
}

private func contains(_ node: LayoutNode, _ id: Id) -> Bool {
    findNode(node, id) != nil
}

/// The tiled drop target under a point, or nil when the point is off the canvas or on the tile
/// being moved. Floating tiles don't take tiled drops: the tile under them does.
public func tiledTargetAt(
    _ dashboard: Dashboard, _ layout: SolvedLayout, _ point: Point, moving: Id? = nil
) -> TiledDropTarget? {
    let canvas = Rect(origin: Point(x: 0, y: 0), size: layout.canvas)
    guard canvas.contains(point) else { return nil }
    let root = dashboard.root

    // An empty dashboard: the first tile fills it
    if case .container(let container) = root, container.children.isEmpty {
        return TiledDropTarget(nodeId: root.id, edge: .fill)
    }

    // Near the edge of the canvas: a tile across the whole side. The first side wins a tie, in
    // the order left, right, top, bottom.
    let fromEdge: [(DropEdge, Double)] = [
        (.left, point.x), (.right, canvas.width - point.x), (.top, point.y),
        (.bottom, canvas.height - point.y),
    ]
    var nearest = fromEdge[0]
    for candidate in fromEdge.dropFirst() where candidate.1 < nearest.1 { nearest = candidate }
    if nearest.1 < outerBand && root.id != moving {
        return TiledDropTarget(nodeId: root.id, edge: nearest.0)
    }

    // The tile under the point, split on the side nearest to it. The deepest tile wins.
    var deepest: SolvedZone?
    for zone in layout.zones where !zone.floating && zone.rect.contains(point) {
        if deepest == nil || zone.depth > deepest!.depth { deepest = zone }
    }
    guard let zone = deepest, zone.nodeId != moving else { return nil }
    // Inside a moved container: nowhere
    if let moving, let located = locateNode(dashboard, moving), contains(located.node, zone.nodeId)
    {
        return nil
    }
    return TiledDropTarget(nodeId: zone.nodeId, edge: edgeAt(zone.rect, point))
}

/// What is dropped: a new tile, or a tile already on the dashboard
public enum DropSubject: Hashable, Sendable {
    case new(DashboardItem)
    case move(nodeId: Id)
}

/// The rectangle the dropped tile would take: the drop is made on a copy and solved. Nil when
/// the drop would not be allowed (the same cases where the drop itself throws or does nothing).
public func previewTiledDrop(
    _ dashboard: Dashboard, _ subject: DropSubject, _ target: TiledDropTarget, canvas: Size
) -> Rect? {
    var newId = nodeIdMaker(dashboard)
    var base = dashboard
    let node: LayoutNode
    switch subject {
    case .new(let item):
        node = itemNode(newId(), item)
    case .move(let nodeId):
        let detached = detachNode(dashboard, nodeId)
        guard let moved = detached.node, locateNode(detached.dashboard, target.nodeId) != nil
        else { return nil }
        base = detached.dashboard
        node = moved
    }
    guard let root = try? dropIntoTiled(base.root, node, target, &newId) else { return nil }
    base.root = root
    // Same canvas as on screen, so a fixed or scrolled canvas previews like it will drop
    base.size = .fixed(width: Int(canvas.width), height: Int(canvas.height))
    return rectOf(solveLayout(base, viewport: canvas), node.id)
}

/// Where a new floating tile goes: centred on the pointer, kept on the canvas
public func floatingRectAt(_ point: Point, size: Size, canvas: Size) -> Rect {
    let width = min(size.width, canvas.width)
    let height = min(size.height, canvas.height)
    let x = min(max(0, point.x - width / 2), canvas.width - width)
    let y = min(max(0, point.y - height / 2), canvas.height - height)
    return Rect(x: jsRound(x), y: jsRound(y), width: width, height: height)
}

/// The size a new floating tile starts at
public func defaultFloatingSize(_ item: DashboardItem) -> Size {
    switch item {
    case .sheet: Size(width: 360, height: 260)
    case .text: Size(width: 280, height: 48)
    case .blank: Size(width: 160, height: 120)
    default: Size(width: 200, height: 160)
    }
}
