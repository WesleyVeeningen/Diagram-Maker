// Flattens the nested header trees into leaves (pane rows or columns) and spans.
// A port of src/render/headers.ts.

struct HeaderSpan: Sendable {
    var node: HeaderNode
    var depth: Int
    /// First leaf index this header covers
    var start: Int
    /// One past the last leaf index
    var end: Int
    var path: [HeaderNode]
}

struct HeaderGrid: Sendable {
    var spans: [HeaderSpan] = []
    /// Root-to-leaf path for each pane line, in order (a spanning leaf repeats)
    var leaves: [[HeaderNode]] = []
    /// The field at each depth, outer to inner
    var fields: [String] = []
    var depth: Int { fields.count }
}

func flattenHeaders(_ roots: [HeaderNode]) -> HeaderGrid {
    var grid = HeaderGrid()
    func walk(_ node: HeaderNode, _ depth: Int, _ path: [HeaderNode]) {
        let here = path + [node]
        if depth >= grid.fields.count { grid.fields.append(node.field) }
        let start = grid.leaves.count
        if node.children.isEmpty {
            for _ in 0..<max(1, node.span ?? 1) { grid.leaves.append(here) }
        } else {
            for child in node.children { walk(child, depth + 1, here) }
        }
        grid.spans.append(
            HeaderSpan(node: node, depth: depth, start: start, end: grid.leaves.count, path: here))
    }
    for root in roots { walk(root, 0, []) }
    return grid
}
