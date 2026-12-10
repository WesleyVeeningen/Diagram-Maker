import DMCore
import DMSpec
import Testing

@testable import DMDashboard

private func ids(_ prefix: String = "w") -> NodeIdMaker {
    // Ids the dashboard can't hold, so "w1", "w2" are fresh
    NodeIdMaker(dashboard(box("zz", .vertical, [])))
}

@Suite struct EditTests {
    // MARK: dropIntoTiled

    private let two = box("n1", .horizontal, [tile("a"), tile("b")])

    @Test func `fills an empty container`() throws {
        var maker = ids()
        let next = try dropIntoTiled(
            box("n1", .vertical, []), tile("x"), TiledDropTarget(nodeId: id("n1"), edge: .fill),
            &maker)
        #expect(shape(next) == "[n1:v x]")
    }

    @Test func `only a container can be filled`() {
        var maker = ids()
        #expect(throws: SpecError.self) {
            try dropIntoTiled(two, tile("x"), TiledDropTarget(nodeId: id("a"), edge: .fill), &maker)
        }
        #expect(throws: SpecError.self) {
            try dropIntoTiled(
                two, tile("x"), TiledDropTarget(nodeId: id("nope"), edge: .left), &maker)
        }
    }

    @Test func `becomes a neighbour when the parent runs the same way, taking half the space`()
        throws
    {
        var maker = ids()
        let next = try dropIntoTiled(
            two, tile("x"), TiledDropTarget(nodeId: id("b"), edge: .left), &maker)
        #expect(shape(next) == "[n1:h a x b]")
        let layout = solveLayout(dashboard(next), viewport: viewport)
        #expect(zoneOf(layout, id("a"))?.rect.width == 500)
        #expect(zoneOf(layout, id("x"))?.rect == Rect(x: 500, y: 0, width: 250, height: 600))
        #expect(zoneOf(layout, id("b"))?.rect.width == 250)
    }

    @Test func `wraps the target in a new container when the parent runs the other way`() throws {
        var maker = ids()
        let next = try dropIntoTiled(
            two, tile("x"), TiledDropTarget(nodeId: id("a"), edge: .bottom), &maker)
        #expect(
            shape(next) == "[n1:h [n1:v a x] b]".replacingOccurrences(of: "[n1:v", with: "[n1:v"))
        let layout = solveLayout(dashboard(next), viewport: viewport)
        #expect(zoneOf(layout, id("x"))?.rect == Rect(x: 0, y: 300, width: 500, height: 300))
    }

    @Test func `splits a fixed tile by pixels`() throws {
        var maker = ids()
        let fixed = box("n1", .horizontal, [tile("a"), tile("b", .fixed(px: 300))])
        let next = try dropIntoTiled(
            fixed, tile("x"), TiledDropTarget(nodeId: id("b"), edge: .right), &maker)
        guard case .container(let container) = next else {
            Issue.record("container expected")
            return
        }
        #expect(container.children.map(\.size) == [nil, .fixed(px: 150), .fixed(px: 150)])
    }

    @Test func `adds to the start or end of a container running that way`() throws {
        var maker = ids()
        #expect(
            shape(
                try dropIntoTiled(
                    two, tile("x"), TiledDropTarget(nodeId: id("n1"), edge: .left), &maker))
                == "[n1:h x a b]")
        // The other way wraps the whole root
        let wrapped = try dropIntoTiled(
            two, tile("x"), TiledDropTarget(nodeId: id("n1"), edge: .top), &maker)
        guard case .container(let outer) = wrapped else {
            Issue.record("container expected")
            return
        }
        #expect(outer.direction == .vertical)
        #expect(outer.children.map(shape) == ["x", "[n1:h a b]"])
    }

    // MARK: removeNode

    @Test func `collapses a container left with one child into that child`() {
        let d = dashboard(
            box(
                "n1", .horizontal,
                [box("n2", .vertical, [tile("a"), tile("b")], size: .fixed(px: 300)), tile("c")]))
        let next = removeNode(d, id("b"))
        #expect(shape(next.root) == "[n1:h a c]")
        guard case .container(let root) = next.root else { return }
        // "a" takes over the container's place and fixed width
        #expect(root.children[0].size == .fixed(px: 300))
    }

    @Test func `keeps the root, even empty`() {
        let d = dashboard(box("n1", .vertical, [tile("a")]))
        #expect(shape(removeNode(d, id("a")).root) == "[n1:v]")
        #expect(removeNode(d, id("n1")) == d)
    }

    @Test func `removes floating tiles`() {
        let d = dashboard(
            box("n1", .vertical, []),
            floating: [Floating(node: tile("f"), x: 0, y: 0, width: 10, height: 10)])
        #expect(removeNode(d, id("f")).floating.isEmpty)
        #expect(removeNode(d, id("nope")) == d)
    }

    @Test
    func `removing a tile from a floating container keeps the rest, and the last one drops it`() {
        let d = dashboard(
            box("n1", .vertical, []),
            floating: [
                Floating(
                    node: box("f", .vertical, [tile("a"), tile("b"), tile("c")]), x: 0, y: 0,
                    width: 10, height: 10)
            ])
        let one = removeNode(d, id("a"))
        #expect(shape(one.floating[0].node) == "[f:v b c]")
        let collapsed = removeNode(one, id("b"))
        #expect(shape(collapsed.floating[0].node) == "[f:v c]")
        #expect(removeNode(collapsed, id("c")).floating.isEmpty)
    }

    // MARK: moving

    private let three = dashboard(box("n1", .horizontal, [tile("a"), tile("b"), tile("c")]))

    @Test func `moves a tile to another side of another tile`() throws {
        let next = try moveToTiled(three, id("a"), TiledDropTarget(nodeId: id("c"), edge: .bottom))
        #expect(shape(next.root) == "[n1:h b [n2:v c a]]")
    }

    @Test func `changes nothing when dropped where it already is`() throws {
        #expect(
            try moveToTiled(three, id("a"), TiledDropTarget(nodeId: id("b"), edge: .left)) == three)
        #expect(
            try moveToTiled(three, id("a"), TiledDropTarget(nodeId: id("a"), edge: .right)) == three
        )
    }

    @Test func `refuses to drop a container into itself`() throws {
        let nested = dashboard(
            box("n1", .horizontal, [box("n2", .vertical, [tile("a"), tile("b")]), tile("c")]))
        #expect(
            try moveToTiled(nested, id("n2"), TiledDropTarget(nodeId: id("a"), edge: .left))
                == nested)
    }

    @Test func `floats a tiled tile and tiles a floating one`() throws {
        let floated = moveToFloating(three, id("b"), Rect(x: 10.4, y: 20, width: 300, height: 200))
        #expect(shape(floated.root) == "[n1:h a c]")
        #expect(
            floated.floating == [Floating(node: tile("b"), x: 10, y: 20, width: 300, height: 200)])

        let tiled = try moveToTiled(
            floated, id("b"), TiledDropTarget(nodeId: id("a"), edge: .right))
        #expect(tiled.floating.isEmpty)
        #expect(shape(tiled.root) == "[n1:h a b c]")
    }

    @Test func `moves a floating tile and brings it to the front`() {
        let box100 = Rect(x: 0, y: 0, width: 100, height: 100)
        let two = addFloating(addFloating(three, sheetItem("s1"), box100), sheetItem("s2"), box100)
        #expect(two.floating.map(\.node.id) == [id("n2"), id("n3")])
        let moved = moveToFloating(two, id("n2"), Rect(x: 40, y: 50, width: 100, height: 100))
        #expect(moved.floating.map(\.node.id) == [id("n3"), id("n2")])
        #expect(moved.floating.map(\.x) == [0, 40])
        #expect(sendToBack(moved, id("n2")).floating[0].node.id == id("n2"))
        #expect(bringToFront(moved, id("n2")) == moved)
        #expect(
            setFloatingRect(moved, id("n2"), Rect(x: 40, y: 50, width: 100, height: 100)) == moved)
    }

    @Test func `setting a floating rectangle keeps hidden and never goes under 1 by 1`() {
        let d = dashboard(
            box("n1", .vertical, []),
            floating: [Floating(node: tile("f"), x: 0, y: 0, width: 10, height: 10, hidden: true)])
        let next = setFloatingRect(d, id("f"), Rect(x: 5.5, y: -0.4, width: 0, height: .nan))
        #expect(next.floating[0].hidden == true)
        #expect(next.floating[0].x == 6)
        #expect(next.floating[0].width == 1)
        #expect(next.floating[0].height == 1)
    }

    // MARK: resizeSplit

    private let row = dashboard(
        box("n1", .horizontal, [tile("a"), tile("b"), tile("c", .fixed(px: 200))]))

    @Test func `moves the split exactly by the delta between two fill tiles`() {
        let next = resizeSplit(row, solveLayout(row, viewport: viewport), id("n1"), 0, 100)
        let after = solveLayout(next, viewport: viewport)
        #expect(zoneOf(after, id("a"))?.rect.width == 500)
        #expect(zoneOf(after, id("b"))?.rect.width == 300)
        #expect(zoneOf(after, id("c"))?.rect.width == 200)
    }

    @Test func `gives a fixed tile new pixels`() {
        let next = resizeSplit(row, solveLayout(row, viewport: viewport), id("n1"), 1, -100)
        guard case .container(let root) = next.root else { return }
        #expect(root.children[2].size == .fixed(px: 300))
    }

    @Test func `stops at the minimum size`() {
        let next = resizeSplit(row, solveLayout(row, viewport: viewport), id("n1"), 0, 10_000)
        #expect(zoneOf(solveLayout(next, viewport: viewport), id("b"))?.rect.width == 120)
    }

    @Test func `turns off distribute evenly`() {
        let even = dashboard(box("n1", .vertical, [tile("a"), tile("b")], evenly: true))
        let next = resizeSplit(even, solveLayout(even, viewport: viewport), id("n1"), 0, 60)
        guard case .container(let root) = next.root else { return }
        #expect(root.distributeEvenly == false)
        #expect(zoneOf(solveLayout(next, viewport: viewport), id("a"))?.rect.height == 360)
    }

    @Test func `changes nothing for a zero delta or a bad index`() {
        let layout = solveLayout(row, viewport: viewport)
        #expect(resizeSplit(row, layout, id("n1"), 0, 0) == row)
        #expect(resizeSplit(row, layout, id("n1"), 2, 50) == row)
        #expect(resizeSplit(row, layout, id("nope"), 0, 50) == row)
    }

    // MARK: settings

    @Test func `settings return an equal dashboard when nothing changes`() {
        #expect(setTileSize(three, id("a"), nil) == three)
        #expect(setDistributeEvenly(three, id("n1"), false) == three)
        #expect(setDashboardSize(three, .automatic) == three)
        #expect(updateItem(three, id("a")) { $0 } == three)
        #expect(setTileSize(three, id("a"), .fixed(px: 80)) != three)
        #expect(
            updateItem(three, id("a")) { _ in .text(JSString("hi")) }.root != three.root)
    }
}
