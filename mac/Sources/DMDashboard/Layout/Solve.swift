import DMCore
import DMSpec

// The layout solver: a dashboard and the space it gets in, to one rectangle per tile (port of
// src/dashboard/layout/solve.ts). Pure, so the editor, the preview and the tests all place tiles
// the same way.
//
// Tiled: every container splits its rectangle along its direction. Fixed tiles take their
// pixels, fill tiles share the rest by weight, nobody goes under its minimum size.
// Floating: absolute rectangles on top of the tiled layout, later ones higher up.

/// The smallest a tile may get. A chart needs room for its axes, a spacer almost none.
public func minItemSize(_ item: DashboardItem) -> Size {
    switch item {
    case .sheet: Size(width: 120, height: 90)
    case .blank: Size(width: 8, height: 8)
    case .text, .navigation: Size(width: 48, height: 28)
    default: Size(width: 72, height: 48)
    }
}

/// The smallest size a node fits in: children side by side along the container's direction,
/// the tallest (or widest) child across it
public func minNodeSize(_ node: LayoutNode) -> Size {
    switch node {
    case .item(let item):
        return minItemSize(item.item)
    case .container(let container):
        let sizes = container.children.map(minNodeSize)
        let totalWidth = sizes.reduce(0) { $0 + $1.width }
        let totalHeight = sizes.reduce(0) { $0 + $1.height }
        let widest = sizes.reduce(0) { max($0, $1.width) }
        let tallest = sizes.reduce(0) { max($0, $1.height) }
        return container.direction == .horizontal
            ? Size(width: totalWidth, height: tallest)
            : Size(width: widest, height: totalHeight)
    }
}

public struct SplitChild: Hashable, Sendable {
    /// Minimum length along the split
    public var min: Double
    /// Fixed pixels, or nil for a fill tile
    public var fixed: Double?
    /// Share of the space left for fill tiles
    public var weight: Double

    public init(min: Double, fixed: Double? = nil, weight: Double) {
        self.min = min
        self.fixed = fixed
        self.weight = weight
    }
}

/// Lengths along one axis. Fixed tiles first get their pixels; when they don't leave the fill
/// tiles their minimum, they give up space down to their own minimum. Fill tiles then share
/// what is left by weight. A share under a tile's minimum freezes that tile at its minimum and
/// the rest is shared again. When even the minimums don't fit, every tile gets its minimum and
/// the row overflows (and is clipped).
public func splitLength(_ total: Double, _ children: [SplitChild], evenly: Bool = false)
    -> [Double]
{
    var lengths = [Double](repeating: 0, count: children.count)
    // Distribute evenly: every tile is a fill tile of the same weight
    let parts =
        evenly
        ? children.map { SplitChild(min: $0.min, fixed: nil, weight: 1) }
        : children

    // Fixed tiles: their pixels, squeezed toward their minimum when the fill tiles need room
    var fixed: [(index: Int, want: Double)] = []
    for (index, child) in parts.enumerated() {
        if let pixels = child.fixed { fixed.append((index, max(pixels, child.min))) }
    }
    let fillMin = parts.reduce(0.0) { $0 + ($1.fixed == nil ? $1.min : 0) }
    let fixedWant = fixed.reduce(0.0) { $0 + $1.want }
    let fixedRoom = max(0, total - fillMin)
    if fixedWant > fixedRoom {
        let fixedMin = fixed.reduce(0.0) { $0 + parts[$1.index].min }
        let excess = fixedWant - fixedMin
        // Share of every fixed tile's extra pixels that still fits
        let keep = excess > 0 ? max(0, fixedRoom - fixedMin) / excess : 0
        for entry in fixed {
            let low = parts[entry.index].min
            lengths[entry.index] = low + (entry.want - low) * keep
        }
    } else {
        for entry in fixed { lengths[entry.index] = entry.want }
    }

    // Fill tiles: share the rest by weight, freezing the ones that would go under their min
    var open = parts.indices.filter { parts[$0].fixed == nil }
    var left = total - fixed.reduce(0.0) { $0 + lengths[$1.index] }
    while true {
        let weight = open.reduce(0.0) { $0 + parts[$1].weight }
        let room = max(0, left)
        let tooSmall = open.filter { room * parts[$0].weight / weight < parts[$0].min }
        if tooSmall.isEmpty {
            for index in open { lengths[index] = room * parts[index].weight / weight }
            return lengths
        }
        for index in tooSmall {
            lengths[index] = parts[index].min
            left -= parts[index].min
        }
        open.removeAll { tooSmall.contains($0) }
    }
}

private struct Place {
    var z: Int
    var floating: Bool
    var depth: Int
    var parentId: Id?
}

/// Solve one node into `rect`, adding its zones and containers to the lists
private func solveNode(
    _ node: LayoutNode, _ rect: Rect, _ place: Place, _ zones: inout [SolvedZone],
    _ containers: inout [SolvedContainer]
) {
    let container: LayoutContainer
    switch node {
    case .item(let item):
        zones.append(
            SolvedZone(
                nodeId: item.id, item: item.item, rect: rect, z: place.z,
                floating: place.floating, depth: place.depth, parentId: place.parentId))
        return
    case .container(let value):
        container = value
    }

    let horizontal = container.direction == .horizontal
    let total = horizontal ? rect.width : rect.height
    let start = horizontal ? rect.x : rect.y
    let lengths = splitLength(
        total,
        container.children.map { child in
            let minimum = minNodeSize(child)
            var fixed: Double?
            var weight = 1.0
            switch child.size {
            case .fixed(let px): fixed = Double(px)
            case .fill(let value): weight = value
            case nil: break
            }
            return SplitChild(
                min: horizontal ? minimum.width : minimum.height, fixed: fixed, weight: weight)
        },
        evenly: container.distributeEvenly)

    // Round the edges, not the lengths, so tiles meet without gaps and the last one ends
    // exactly on the container's edge (unless the minimums overflow it)
    var edges = [start]
    var sum = 0.0
    for length in lengths {
        sum += length
        edges.append(jsRound(start + sum))
    }

    containers.append(
        SolvedContainer(
            nodeId: container.id, direction: container.direction, rect: rect, z: place.z,
            floating: place.floating, depth: place.depth, parentId: place.parentId,
            children: container.children.enumerated().map { index, child in
                SolvedChild(nodeId: child.id, length: edges[index + 1] - edges[index])
            }))

    for (index, child) in container.children.enumerated() {
        let from = edges[index]
        let length = edges[index + 1] - from
        let childRect =
            horizontal
            ? Rect(x: from, y: rect.y, width: length, height: rect.height)
            : Rect(x: rect.x, y: from, width: rect.width, height: length)
        solveNode(
            child, childRect,
            Place(
                z: place.z, floating: place.floating, depth: place.depth + 1,
                parentId: container.id),
            &zones, &containers)
    }
}

/// The whole dashboard in a viewport (the space the editor or viewer gives it)
public func solveLayout(_ dashboard: Dashboard, viewport: Size) -> SolvedLayout {
    let canvas = canvasSize(dashboard.size, viewport: viewport, min: minNodeSize(dashboard.root))
    var zones: [SolvedZone] = []
    var containers: [SolvedContainer] = []

    solveNode(
        dashboard.root, Rect(origin: Point(x: 0, y: 0), size: canvas),
        Place(z: 0, floating: false, depth: 0), &zones, &containers)

    for (index, floating) in dashboard.floating.enumerated() {
        if floating.hidden == true { continue }
        let rect = Rect(
            x: Double(floating.x), y: Double(floating.y), width: Double(floating.width),
            height: Double(floating.height))
        solveNode(
            floating.node, rect, Place(z: index + 1, floating: true, depth: 0), &zones,
            &containers)
    }

    return SolvedLayout(canvas: canvas, zones: zones, containers: containers)
}

public func zoneOf(_ layout: SolvedLayout, _ nodeId: Id) -> SolvedZone? {
    layout.zones.first { $0.nodeId == nodeId }
}

/// The rectangle of any solved node, tile or container
public func rectOf(_ layout: SolvedLayout, _ nodeId: Id) -> Rect? {
    zoneOf(layout, nodeId)?.rect ?? layout.containers.first { $0.nodeId == nodeId }?.rect
}
