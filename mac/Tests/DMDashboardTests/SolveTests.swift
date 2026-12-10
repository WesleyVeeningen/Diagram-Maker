import DMCore
import DMSpec
import Testing

@testable import DMDashboard

@Suite struct SolveTests {
    @Test func `splits a horizontal container left to right`() {
        let layout = solveLayout(
            dashboard(box("n1", .horizontal, [tile("a"), tile("b")])), viewport: viewport)
        #expect(layout.canvas == viewport)
        #expect(zoneOf(layout, id("a"))?.rect == Rect(x: 0, y: 0, width: 500, height: 600))
        #expect(zoneOf(layout, id("b"))?.rect == Rect(x: 500, y: 0, width: 500, height: 600))
    }

    @Test func `nests containers and rounds edges so tiles meet without gaps`() throws {
        let root = box(
            "n1", .vertical,
            [tile("a"), box("n2", .horizontal, [tile("b"), tile("c"), tile("d")])])
        let layout = solveLayout(dashboard(root), viewport: viewport)
        let b = try #require(zoneOf(layout, id("b"))?.rect)
        let c = try #require(zoneOf(layout, id("c"))?.rect)
        let d = try #require(zoneOf(layout, id("d"))?.rect)
        #expect(b.y == 300)
        #expect(b.x + b.width == c.x)
        #expect(c.x + c.width == d.x)
        #expect(d.x + d.width == 1000)
        #expect([b.width, c.width, d.width].sorted() == [333, 333, 334])
        #expect(zoneOf(layout, id("b"))?.depth == 2)
        #expect(zoneOf(layout, id("b"))?.parentId == id("n2"))
    }

    @Test func `gives fixed tiles their pixels`() {
        let root = box("n1", .horizontal, [tile("a"), tile("legend", .fixed(px: 200))])
        let layout = solveLayout(dashboard(root), viewport: viewport)
        #expect(zoneOf(layout, id("legend"))?.rect == Rect(x: 800, y: 0, width: 200, height: 600))
        #expect(
            layout.containers[0].children == [
                SolvedChild(nodeId: id("a"), length: 800),
                SolvedChild(nodeId: id("legend"), length: 200),
            ])
    }

    @Test func `grows an automatic canvas to fit the minimum sizes`() {
        // Ten sheets side by side need 10 × 120 px
        let root = box("n1", .horizontal, (0..<10).map { tile("s\($0)") })
        #expect(minNodeSize(root) == Size(width: 1200, height: 90))
        let layout = solveLayout(dashboard(root), viewport: viewport)
        #expect(layout.canvas == Size(width: 1200, height: 600))
        #expect(zoneOf(layout, id("s9"))?.rect.x == 1080)
    }

    @Test func `stacks floating tiles on top in list order`() {
        let d = dashboard(
            box("n1", .vertical, [tile("a")]),
            floating: [
                Floating(node: tile("f1"), x: 10, y: 20, width: 300, height: 200),
                Floating(node: tile("hidden"), x: 0, y: 0, width: 10, height: 10, hidden: true),
                Floating(node: tile("f2"), x: 50, y: 60, width: 100, height: 100),
            ])
        let layout = solveLayout(d, viewport: viewport)
        #expect(layout.zones.map(\.nodeId) == [id("a"), id("f1"), id("f2")])
        #expect(layout.zones.map(\.z) == [0, 1, 3])
        #expect(layout.zones.map(\.floating) == [false, true, true])
        #expect(zoneOf(layout, id("f1"))?.rect == Rect(x: 10, y: 20, width: 300, height: 200))
    }

    @Test func `lays out a floating container inside its rectangle`() {
        let d = dashboard(
            box("n1", .vertical, []),
            floating: [
                Floating(
                    node: box("n2", .vertical, [tile("a"), tile("b")]), x: 100, y: 100, width: 200,
                    height: 400)
            ])
        let layout = solveLayout(d, viewport: viewport)
        #expect(zoneOf(layout, id("b"))?.rect == Rect(x: 100, y: 300, width: 200, height: 200))
        #expect(rectOf(layout, id("n2")) == Rect(x: 100, y: 100, width: 200, height: 400))
    }

    @Test func `minimum sizes follow the item kind`() {
        #expect(minItemSize(sheetItem("s")) == Size(width: 120, height: 90))
        #expect(minItemSize(.blank) == Size(width: 8, height: 8))
        #expect(minItemSize(.text(JSString("hi"))) == Size(width: 48, height: 28))
        #expect(
            minItemSize(.navigation(target: id("d"), label: JSString("Go")))
                == Size(width: 48, height: 28))
        #expect(
            minItemSize(.legend(LegendItem(sheetId: id("s"), encoding: .color)))
                == Size(width: 72, height: 48))
    }

    @Test func `solves the example dashboard at its fixed size`() throws {
        let workbook = try Fixtures.workbook("example-dashboard.dmw")
        let layout = solveLayout(workbook.dashboards[0], viewport: viewport)
        #expect(layout.canvas == Size(width: 1200, height: 800))
        // The title takes a 48 px band across the top, the right column is fixed at 240 px, and
        // the two stacked sheets share the rest evenly
        #expect(zoneOf(layout, id("n10"))?.floating == false)
        #expect(zoneOf(layout, id("n10"))?.rect == Rect(x: 0, y: 0, width: 1200, height: 48))
        #expect(rectOf(layout, id("n5")) == Rect(x: 960, y: 48, width: 240, height: 752))
        #expect(zoneOf(layout, id("n3"))?.rect == Rect(x: 0, y: 48, width: 960, height: 376))
        #expect(zoneOf(layout, id("n4"))?.rect == Rect(x: 0, y: 424, width: 960, height: 376))
    }

    /// A floating title over the first sheet once hid its own title (Sales by region). No tile of
    /// any example may cover another, at any viewport. (The `everything-*` workbooks float tiles over others on purpose.)
    @Test(arguments: Fixtures.workbooks().filter { $0.hasPrefix("example-") })
    func `covers no tile of a dashboard with another`(name: String) throws {
        let workbook = try Fixtures.workbook(name)
        let viewports = [viewport, Size(width: 1440, height: 900), Size(width: 375, height: 667)]
        for dashboard in workbook.dashboards {
            for viewport in viewports {
                let zones = solveLayout(dashboard, viewport: viewport).zones
                for (i, a) in zones.enumerated() {
                    for (j, b) in zones.enumerated() where i != j {
                        let overlapX = min(a.rect.x + a.rect.width, b.rect.x + b.rect.width)
                        let overlapY = min(a.rect.y + a.rect.height, b.rect.y + b.rect.height)
                        let overlaps =
                            overlapX > max(a.rect.x, b.rect.x) && overlapY > max(a.rect.y, b.rect.y)
                        #expect(
                            !overlaps,
                            "\(name): \(a.nodeId.string) overlaps \(b.nodeId.string) at \(viewport)"
                        )
                    }
                }
            }
        }
    }
}
