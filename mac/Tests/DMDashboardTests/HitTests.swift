import DMSpec
import Testing

@testable import DMDashboard

@Suite struct HitTests {
    @Test func `edgeAt picks the side by the diagonals`() {
        let rect = Rect(x: 0, y: 0, width: 200, height: 100)
        #expect(edgeAt(rect, Point(x: 20, y: 50)) == .left)
        #expect(edgeAt(rect, Point(x: 190, y: 50)) == .right)
        #expect(edgeAt(rect, Point(x: 100, y: 10)) == .top)
        #expect(edgeAt(rect, Point(x: 100, y: 90)) == .bottom)
    }

    private let d = dashboard(box("n1", .horizontal, [tile("a"), tile("b")]))

    @Test func `fills an empty dashboard`() {
        let empty = dashboard(box("n1", .vertical, []))
        let target = tiledTargetAt(
            empty, solveLayout(empty, viewport: viewport), Point(x: 500, y: 300))
        #expect(target == TiledDropTarget(nodeId: id("n1"), edge: .fill))
    }

    @Test func `splits the tile under the pointer on its nearest side`() {
        let layout = solveLayout(d, viewport: viewport)
        #expect(
            tiledTargetAt(d, layout, Point(x: 700, y: 550))
                == TiledDropTarget(nodeId: id("b"), edge: .bottom))
        #expect(
            tiledTargetAt(d, layout, Point(x: 30, y: 300))
                == TiledDropTarget(nodeId: id("a"), edge: .left))
    }

    @Test func `spans the whole side near the canvas edge`() {
        let layout = solveLayout(d, viewport: viewport)
        #expect(
            tiledTargetAt(d, layout, Point(x: 400, y: 5))
                == TiledDropTarget(nodeId: id("n1"), edge: .top))
    }

    @Test func `has no target off the canvas or on the tile being moved`() {
        let layout = solveLayout(d, viewport: viewport)
        #expect(tiledTargetAt(d, layout, Point(x: -5, y: 300)) == nil)
        #expect(tiledTargetAt(d, layout, Point(x: 1000, y: 300)) == nil)
        #expect(tiledTargetAt(d, layout, Point(x: 250, y: 300), moving: id("a")) == nil)
    }

    @Test func `the preview is the rectangle the tile gets after the drop`() throws {
        let target = TiledDropTarget(nodeId: id("a"), edge: .top)
        let preview = previewTiledDrop(d, .new(sheetItem("x")), target, canvas: viewport)
        #expect(preview == Rect(x: 0, y: 0, width: 500, height: 300))
        let dropped = solveLayout(try addTiled(d, sheetItem("x"), target), viewport: viewport)
        #expect(zoneOf(dropped, id("n2"))?.rect == preview)
    }

    @Test func `previews a move`() {
        let three = dashboard(box("n1", .horizontal, [tile("a"), tile("b"), tile("c")]))
        let preview = previewTiledDrop(
            three, .move(nodeId: id("a")), TiledDropTarget(nodeId: id("c"), edge: .right),
            canvas: viewport)
        #expect(preview == Rect(x: 750, y: 0, width: 250, height: 600))
    }

    @Test func `a preview that could not be dropped is nil`() {
        #expect(
            previewTiledDrop(
                d, .new(sheetItem("x")), TiledDropTarget(nodeId: id("a"), edge: .fill),
                canvas: viewport) == nil)
        #expect(
            previewTiledDrop(
                d, .move(nodeId: id("nope")), TiledDropTarget(nodeId: id("a"), edge: .left),
                canvas: viewport) == nil)
    }

    @Test func `floatingRectAt centres on the pointer and stays on the canvas`() {
        let canvas = Size(width: 1000, height: 600)
        let size = Size(width: 200, height: 100)
        #expect(
            floatingRectAt(Point(x: 500, y: 300), size: size, canvas: canvas)
                == Rect(x: 400, y: 250, width: 200, height: 100))
        #expect(
            floatingRectAt(Point(x: 990, y: 5), size: size, canvas: canvas)
                == Rect(x: 800, y: 0, width: 200, height: 100))
    }

    @Test func `new floating tiles start at a size by kind`() {
        #expect(defaultFloatingSize(sheetItem("s")) == Size(width: 360, height: 260))
        #expect(defaultFloatingSize(.blank) == Size(width: 160, height: 120))
    }
}
