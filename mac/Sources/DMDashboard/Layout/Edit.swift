import DMCore
import DMSpec

// Editing the layout: add, move, remove and resize tiles, tiled and floating (port of
// src/dashboard/layout/edit.ts). Pure: every function returns a new dashboard, or a value equal
// to the one it got when nothing changed, so the editor adds no undo step for a drag that ends
// where it started.

// MARK: node ids

/// A fresh layout node id for this dashboard: n1, n2, ...
public func newNodeId(_ dashboard: Dashboard, extra: [Id] = []) -> Id {
    nextId("n", taken: dashboardIds(dashboard) + extra)
}

/// Hands out node ids one by one, so one edit can make several nodes
public struct NodeIdMaker: Sendable {
    private let dashboard: Dashboard
    private var made: [Id] = []

    public init(_ dashboard: Dashboard) {
        self.dashboard = dashboard
    }

    public mutating func callAsFunction() -> Id {
        let id = newNodeId(dashboard, extra: made)
        made.append(id)
        return id
    }
}

public func nodeIdMaker(_ dashboard: Dashboard) -> NodeIdMaker {
    NodeIdMaker(dashboard)
}

public func itemNode(_ id: Id, _ item: DashboardItem) -> LayoutNode {
    .item(LayoutItem(id: id, item: item))
}

// MARK: finding nodes

public func findNode(_ root: LayoutNode, _ id: Id) -> LayoutNode? {
    if root.id == id { return root }
    guard case .container(let container) = root else { return nil }
    for child in container.children {
        if let found = findNode(child, id) { return found }
    }
    return nil
}

/// Where a node lives: in the tiled tree, or in floating entry `floatingIndex`
public struct LocatedNode: Hashable, Sendable {
    public var node: LayoutNode
    public var floatingIndex: Int?
}

public func locateNode(_ dashboard: Dashboard, _ id: Id) -> LocatedNode? {
    if let tiled = findNode(dashboard.root, id) { return LocatedNode(node: tiled) }
    for (index, floating) in dashboard.floating.enumerated() {
        if let node = findNode(floating.node, id) {
            return LocatedNode(node: node, floatingIndex: index)
        }
    }
    return nil
}

public func parentOf(_ root: LayoutNode, _ id: Id) -> LayoutContainer? {
    guard case .container(let container) = root else { return nil }
    for child in container.children {
        if child.id == id { return container }
        if let found = parentOf(child, id) { return found }
    }
    return nil
}

/// Replace one node of a tree. The same tree comes back when the node isn't in it.
private func replaceNode(_ root: LayoutNode, _ id: Id, _ replace: (LayoutNode) -> LayoutNode)
    -> LayoutNode
{
    if root.id == id { return replace(root) }
    guard case .container(var container) = root else { return root }
    container.children = container.children.map { replaceNode($0, id, replace) }
    return .container(container)
}

extension LayoutNode {
    /// The node with `size`, or without one when `size` is nil
    func withSize(_ size: TileSize?) -> LayoutNode {
        switch self {
        case .item(var item):
            item.size = size
            return .item(item)
        case .container(var container):
            container.size = size
            return .container(container)
        }
    }
}

// MARK: adding tiled tiles

private func axisOf(_ edge: DropEdge) -> LayoutDirection {
    edge == .left || edge == .right ? .horizontal : .vertical
}

private func goesFirst(_ edge: DropEdge) -> Bool {
    edge == .left || edge == .top
}

/// The target gives half its space to the new tile: half its weight, or half its pixels
private func splitSize(_ size: TileSize?) -> (keep: TileSize, give: TileSize) {
    if case .fixed(let px) = size {
        let half = Int((Double(px) / 2).rounded(.down))
        return (.fixed(px: px - half), .fixed(px: half))
    }
    var weight = 1.0
    if case .fill(let value) = size { weight = value }
    weight /= 2
    return (.fill(weight: weight), .fill(weight: weight))
}

/// Put `node` on one side of the target tile (dashboards-sharing.md §1.2):
/// - the target's parent already runs that way: the new tile becomes its neighbour
/// - otherwise the target is wrapped in a new container running that way
/// - a container that runs that way takes it as its first or last child
/// - `fill` on an empty container makes it its only child
public func dropIntoTiled(
    _ root: LayoutNode, _ node: LayoutNode, _ target: TiledDropTarget, _ newId: inout NodeIdMaker
) throws -> LayoutNode {
    guard let targetNode = findNode(root, target.nodeId) else {
        throw SpecError("Unknown layout node \"\(target.nodeId.string)\"")
    }
    let fresh = node.withSize(nil)

    if target.edge == .fill {
        guard case .container(var container) = targetNode else {
            throw SpecError("Only a container can be filled")
        }
        container.children.append(fresh)
        return replaceNode(root, container.id) { _ in .container(container) }
    }

    let axis = axisOf(target.edge)
    let first = goesFirst(target.edge)

    // A container running the right way: first or last child
    if case .container(var container) = targetNode, container.direction == axis {
        if first {
            container.children.insert(fresh, at: 0)
        } else {
            container.children.append(fresh)
        }
        return replaceNode(root, container.id) { _ in .container(container) }
    }

    // A parent running the right way: neighbour, sharing the target's space
    if var parent = parentOf(root, targetNode.id), parent.direction == axis {
        let (keep, give) = splitSize(targetNode.size)
        parent.children = parent.children.flatMap { child -> [LayoutNode] in
            if child.id != targetNode.id { return [child] }
            let resized = child.withSize(keep)
            let added = fresh.withSize(give)
            return first ? [added, resized] : [resized, added]
        }
        return replaceNode(root, parent.id) { _ in .container(parent) }
    }

    // Otherwise wrap the target. The wrapper takes the target's place and size.
    let inner = targetNode.withSize(nil)
    let wrapper = LayoutNode.container(
        LayoutContainer(
            id: newId(), direction: axis, distributeEvenly: false,
            children: first ? [fresh, inner] : [inner, fresh], size: targetNode.size))
    return replaceNode(root, targetNode.id) { _ in wrapper }
}

/// Add a new tile to the tiled layout
public func addTiled(_ dashboard: Dashboard, _ item: DashboardItem, _ target: TiledDropTarget)
    throws -> Dashboard
{
    var newId = nodeIdMaker(dashboard)
    let node = itemNode(newId(), item)
    var next = dashboard
    next.root = try dropIntoTiled(dashboard.root, node, target, &newId)
    return next
}

/// Add a new floating tile on top of everything
public func addFloating(_ dashboard: Dashboard, _ item: DashboardItem, _ rect: Rect) -> Dashboard {
    let node = itemNode(newNodeId(dashboard), item)
    var next = dashboard
    next.floating.append(floatingAt(node, rect))
    return next
}

/// A whole number of pixels, rounded like `Math.round`. A value no pixel count can hold
/// (not a number, or far beyond the canvas) becomes 0 or the nearest bound instead of trapping.
private func wholePixels(_ value: Double) -> Int {
    guard value.isFinite else { return 0 }
    return Int(min(1e9, max(-1e9, jsRound(value))))
}

private func floatingAt(_ node: LayoutNode, _ rect: Rect) -> Floating {
    Floating(
        node: node.withSize(nil), x: wholePixels(rect.x), y: wholePixels(rect.y),
        width: max(1, wholePixels(rect.width)), height: max(1, wholePixels(rect.height)))
}

// MARK: removing

/// Take a node out of the tiled tree. A container left empty goes too, and one left with a
/// single child is replaced by that child, so nesting doesn't pile up. The root stays.
private func pruneTiled(_ root: LayoutNode, _ id: Id) -> LayoutNode {
    guard case .container(var container) = root else { return root }
    var changed = false
    var children: [LayoutNode] = []
    for child in container.children {
        if child.id == id {
            changed = true
            continue
        }
        let next = pruneTiled(child, id)
        if next != child {
            changed = true
            if case .container(let inner) = next {
                if inner.children.isEmpty { continue }
                if inner.children.count == 1 {
                    // The only child takes the container's place and size
                    children.append(inner.children[0].withSize(inner.size))
                    continue
                }
            }
        }
        children.append(next)
    }
    guard changed else { return root }
    container.children = children
    return .container(container)
}

public struct Detached: Hashable, Sendable {
    public var dashboard: Dashboard
    public var node: LayoutNode?
}

/// Take a node out of the dashboard, wherever it is. Returns the node, so it can be put
/// somewhere else. The tiled root can't be taken out.
public func detachNode(_ dashboard: Dashboard, _ id: Id) -> Detached {
    if dashboard.root.id == id { return Detached(dashboard: dashboard) }
    guard let located = locateNode(dashboard, id) else { return Detached(dashboard: dashboard) }
    var next = dashboard

    guard let index = located.floatingIndex else {
        next.root = pruneTiled(dashboard.root, id)
        return Detached(dashboard: next, node: located.node)
    }

    let entry = dashboard.floating[index]
    if entry.node.id == id {
        next.floating.remove(at: index)
    } else {
        // A tile inside a floating container
        let inner = pruneTiled(entry.node, id)
        if case .container(let container) = inner, container.children.isEmpty {
            next.floating.remove(at: index)
        } else {
            next.floating[index].node = inner
        }
    }
    return Detached(dashboard: next, node: located.node)
}

public func removeNode(_ dashboard: Dashboard, _ id: Id) -> Dashboard {
    detachNode(dashboard, id).dashboard
}

// MARK: moving

/// Move a tile (tiled or floating) to a side of another tiled tile
public func moveToTiled(_ dashboard: Dashboard, _ id: Id, _ target: TiledDropTarget) throws
    -> Dashboard
{
    if target.nodeId == id { return dashboard }
    // Dropping a container into itself
    guard let located = locateNode(dashboard, id),
        findNode(located.node, target.nodeId) == nil
    else { return dashboard }

    // Already right there: a neighbour on that side of the target in the same container
    if let parent = parentOf(dashboard.root, id), located.floatingIndex == nil,
        target.edge != .fill,
        let at = parent.children.firstIndex(where: { $0.id == id })
    {
        let neighbourAt = goesFirst(target.edge) ? at + 1 : at - 1
        if parent.children.indices.contains(neighbourAt),
            parent.children[neighbourAt].id == target.nodeId,
            parent.direction == axisOf(target.edge)
        {
            return dashboard
        }
    }

    let detached = detachNode(dashboard, id)
    guard let node = detached.node, locateNode(detached.dashboard, target.nodeId) != nil else {
        return dashboard
    }
    var newId = nodeIdMaker(dashboard)
    var next = detached.dashboard
    next.root = try dropIntoTiled(next.root, node, target, &newId)
    return next
}

/// Float a tile at `rect`, on top of everything. A floating tile is moved instead.
public func moveToFloating(_ dashboard: Dashboard, _ id: Id, _ rect: Rect) -> Dashboard {
    guard let located = locateNode(dashboard, id) else { return dashboard }
    if let index = located.floatingIndex, dashboard.floating[index].node.id == id {
        return bringToFront(setFloatingRect(dashboard, id, rect), id)
    }
    let detached = detachNode(dashboard, id)
    guard let node = detached.node else { return dashboard }
    var next = detached.dashboard
    next.floating.append(floatingAt(node, rect))
    return next
}

/// New position and size of a floating tile. Pixels are whole numbers; at least 1×1.
public func setFloatingRect(_ dashboard: Dashboard, _ id: Id, _ rect: Rect) -> Dashboard {
    guard let index = dashboard.floating.firstIndex(where: { $0.node.id == id }) else {
        return dashboard
    }
    let placed = floatingAt(dashboard.floating[index].node, rect)
    var next = dashboard
    next.floating[index].x = placed.x
    next.floating[index].y = placed.y
    next.floating[index].width = placed.width
    next.floating[index].height = placed.height
    return next
}

/// Floating z-order: later entries draw on top
public func bringToFront(_ dashboard: Dashboard, _ id: Id) -> Dashboard {
    guard let index = dashboard.floating.firstIndex(where: { $0.node.id == id }),
        index != dashboard.floating.count - 1
    else { return dashboard }
    var next = dashboard
    next.floating.append(next.floating.remove(at: index))
    return next
}

public func sendToBack(_ dashboard: Dashboard, _ id: Id) -> Dashboard {
    guard let index = dashboard.floating.firstIndex(where: { $0.node.id == id }), index > 0
    else { return dashboard }
    var next = dashboard
    next.floating.insert(next.floating.remove(at: index), at: 0)
    return next
}

// MARK: resizing tiled tiles

private func roundWeight(_ weight: Double) -> Double {
    max(0.0001, jsRound(weight * 10000) / 10000)
}

/// Move the split between child `index` and `index + 1` of a container by `delta` pixels.
/// Lengths come from the solved layout. Fixed tiles get new pixels; fill tiles new weights,
/// worked out so the split lands exactly under the pointer. Neither side goes under its
/// minimum. Resizing a container that distributes evenly turns that off.
public func resizeSplit(
    _ dashboard: Dashboard, _ layout: SolvedLayout, _ containerId: Id, _ index: Int,
    _ delta: Double
) -> Dashboard {
    guard let located = locateNode(dashboard, containerId),
        case .container(let container) = located.node,
        let solved = layout.containers.first(where: { $0.nodeId == containerId }),
        container.children.indices.contains(index),
        container.children.indices.contains(index + 1),
        solved.children.count == container.children.count
    else { return dashboard }
    let a = container.children[index]
    let b = container.children[index + 1]

    let horizontal = container.direction == .horizontal
    let lengths = solved.children.map(\.length)
    func minimum(_ node: LayoutNode) -> Double {
        let size = minNodeSize(node)
        return horizontal ? size.width : size.height
    }
    // Keep both sides at or above their minimum
    let lowest = minimum(a) - lengths[index]
    let highest = lengths[index + 1] - minimum(b)
    let step = jsRound(min(highest, max(lowest, delta)))
    if step == 0 || lowest > highest { return dashboard }

    var next = lengths
    next[index] += step
    next[index + 1] -= step

    var children: [LayoutNode]
    if container.distributeEvenly {
        // Every child becomes a fill tile weighted by its length
        let average = next.reduce(0, +) / Double(next.count)
        let mean = average == 0 || average.isNaN ? 1 : average
        children = container.children.enumerated().map { i, child in
            child.withSize(.fill(weight: roundWeight(next[i] / mean)))
        }
    } else {
        // Pixels per unit of weight stay the same, so the other fill tiles don't move
        var fillLength = 0.0
        var fillWeight = 0.0
        for (i, child) in container.children.enumerated() {
            switch child.size {
            case .fixed: continue
            case .fill(let weight): fillWeight += weight
            case nil: fillWeight += 1
            }
            fillLength += lengths[i]
        }
        let perWeight = fillLength > 0 && fillWeight > 0 ? fillLength / fillWeight : 1
        children = container.children.enumerated().map { i, child in
            if i != index && i != index + 1 { return child }
            if case .fixed = child.size { return child.withSize(.fixed(px: wholePixels(next[i]))) }
            return child.withSize(.fill(weight: roundWeight(next[i] / perWeight)))
        }
    }

    var updated = container
    updated.distributeEvenly = false
    updated.children = children
    return replaceAnywhere(dashboard, containerId) { _ in .container(updated) }
}

/// Replace a node in the tiled tree or inside a floating entry
private func replaceAnywhere(
    _ dashboard: Dashboard, _ id: Id, _ replace: (LayoutNode) -> LayoutNode
) -> Dashboard {
    var next = dashboard
    next.root = replaceNode(dashboard.root, id, replace)
    if next.root != dashboard.root { return next }
    next.floating = dashboard.floating.map { entry in
        var copy = entry
        copy.node = replaceNode(entry.node, id, replace)
        return copy
    }
    return next
}

// MARK: tile settings

/// Change what a tile shows (the text of a text tile, a sheet's title, ...)
public func updateItem(
    _ dashboard: Dashboard, _ id: Id, _ update: (DashboardItem) -> DashboardItem
) -> Dashboard {
    replaceAnywhere(dashboard, id) { node in
        guard case .item(var item) = node else { return node }
        item.item = update(item.item)
        return .item(item)
    }
}

/// Fixed pixels or a fill weight along the parent's direction; nil is fill weight 1
public func setTileSize(_ dashboard: Dashboard, _ id: Id, _ size: TileSize?) -> Dashboard {
    replaceAnywhere(dashboard, id) { $0.withSize(size) }
}

public func setDistributeEvenly(_ dashboard: Dashboard, _ id: Id, _ evenly: Bool) -> Dashboard {
    replaceAnywhere(dashboard, id) { node in
        guard case .container(var container) = node else { return node }
        container.distributeEvenly = evenly
        return .container(container)
    }
}

public func setDashboardSize(_ dashboard: Dashboard, _ size: DashboardSize) -> Dashboard {
    var next = dashboard
    next.size = size
    return next
}
