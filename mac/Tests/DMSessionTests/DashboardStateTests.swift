import DMCompiler
import DMCore
import DMDashboard
import DMSpec
import Foundation
import Testing

@testable import DMSession

/// A session on orders.csv with two sheets: Sales by region (Region on Rows, SUM(Sales) on
/// Columns) and Sales by category (Category on Rows, SUM(Sales) on Columns)
func twoSheetSession() async throws -> WorkbookSession {
    let session = WorkbookSession()
    session.debounce = .zero
    session.today = { "2026-01-01" }
    try await session.openDataFile(ordersURL)
    session.apply("Build") { workbook in
        var next = try addFieldToShelf(workbook, "sheet1", "region", .shelf(.rows))
        next = try addFieldToShelf(
            next, "sheet1", "sales", .shelf(.columns), NewPill(aggregation: .sum))
        next = try addSheet(
            next, NewSheet(dataSourceId: "orders", id: "sheet2", name: "Sales by category"))
        next = try addFieldToShelf(next, "sheet2", "category", .shelf(.rows))
        next = try addFieldToShelf(
            next, "sheet2", "sales", .shelf(.columns), NewPill(aggregation: .sum))
        next.sheets[0].name = "Sales by region"
        return next
    }
    return session
}

func sheetItem(_ sheetId: Id) -> DashboardItem {
    .sheet(SheetItem(sheetId: sheetId, fit: .entire, showTitle: true))
}

/// A new dashboard on `session`, its editor 1000 × 600
func newBoard(_ session: WorkbookSession) throws -> DashboardState {
    let id = try #require(session.newDashboard())
    let state = session.dashboardState(for: id)
    state.viewport = Size(width: 1000, height: 600)
    return state
}

@MainActor @Suite struct DashboardStateTests {
    @Test func `New Dashboard adds an empty automatic dashboard, shows it, as one undo step`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let undo = UndoManager()
        undo.groupsByEvent = false
        session.undoManager = undo

        undo.beginUndoGrouping()
        let id = try #require(session.newDashboard())
        undo.endUndoGrouping()
        #expect(session.activeDashboardId == id)
        #expect(session.activeDashboard?.name == "Dashboard 1")
        #expect(session.activeDashboard?.size == .automatic)
        #expect(session.workbook.order.last == id)
        #expect(session.activeSheetId == "sheet1", "the sheet behind it stays")
        #expect(undo.undoActionName == "New Dashboard")
        #expect(session.dashboardState(for: id).isEmpty)

        undo.undo()
        #expect(session.workbook.dashboards.isEmpty)
        #expect(session.activeDashboardId == nil)

        undo.redo()
        session.selectSheet("sheet2")
        #expect(session.activeDashboardId == nil)
        session.selectDashboard(id)
        #expect(session.activeDashboardId == id)
    }

    @Test func `the pane lists every sheet and the objects`() async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        #expect(state.sheetEntries.map(\.label) == ["Sales by region", "Sales by category"])
        #expect(state.objectEntries.map(\.label) == ["Text", "Image", "Blank", "Legend", "Filter"])
        let filter = try #require(state.objectEntries.last)
        #expect(filter.item == nil, "no sheet has a filter yet")
        #expect(filter.reason == "Add a filter to a sheet first")
        #expect(state.objectEntries[3].item != nil, "a legend of the first sheet")
    }

    @Test func `a dragged sheet shows the exact rectangle it will take, then drops there`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)

        // The first sheet fills the empty dashboard
        state.beginDrag(.new(sheetItem("sheet1")), label: "Sales by region")
        state.moveDrag(to: Point(x: 500, y: 300), shift: false)
        let first = try #require(state.plan)
        #expect(first.target == TiledDropTarget(nodeId: "n1", edge: .fill))
        #expect(first.rect == Rect(x: 0, y: 0, width: 1000, height: 600))
        let n2 = try #require(state.endDrag())
        #expect(state.drag == nil)
        #expect(rectOf(state.layout, n2) == first.rect)
        #expect(state.selectedId == n2)
        #expect(session.lastChange == "Add Sales by region")

        // The second, on the right half of the first: the indicator is the tile's future place
        state.beginDrag(.new(sheetItem("sheet2")), label: "Sales by category")
        state.moveDrag(to: Point(x: 900, y: 300), shift: false)
        let second = try #require(state.plan)
        #expect(second.target == TiledDropTarget(nodeId: n2, edge: .right))
        #expect(second.rect == Rect(x: 500, y: 0, width: 500, height: 600))
        let n3 = try #require(state.endDrag())
        #expect(rectOf(state.layout, n3) == second.rect)
        #expect(rectOf(state.layout, n2) == Rect(x: 0, y: 0, width: 500, height: 600))

        // Off the canvas: no plan, and releasing there drops nothing
        let before = session.workbook
        state.beginDrag(.new(.blank), label: "Blank")
        state.moveDrag(to: nil, shift: false)
        #expect(state.plan == nil)
        #expect(state.endDrag() == nil)
        #expect(session.workbook == before)
    }

    @Test func `Shift floats a tile centred on the pointer, and floats a tiled one off`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        let tiled = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))

        let planned = try #require(
            state.plan(for: .new(.blank), at: Point(x: 300, y: 200), shift: true))
        #expect(planned == .floating(rect: Rect(x: 220, y: 140, width: 160, height: 120)))
        let blank = try #require(
            state.drop(.new(.blank), label: "Blank", at: Point(x: 300, y: 200), shift: true))
        let zone = try #require(zoneOf(state.layout, blank))
        #expect(zone.floating && zone.rect == planned.rect)

        // A floating tile dragged with Shift goes back in the tiles: the plan shows where
        state.dragFloating(blank, from: zone.rect, by: Point(x: 500, y: 0), shift: true)
        let back = try #require(state.plan)
        #expect(back.target?.nodeId == tiled)
        state.endFloatingMove(blank, from: zone.rect, by: Point(x: 500, y: 0), shift: true)
        #expect(state.plan == nil && state.draft == nil)
        #expect(zoneOf(state.layout, blank)?.floating == false)
        #expect(rectOf(state.layout, blank) == back.rect)
    }

    @Test func `the floating switch makes new tiles float, and Shift flips it back`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        state.floatingByDefault = true
        let planned = state.plan(
            for: .new(sheetItem("sheet1")), at: Point(x: 500, y: 300), shift: false)
        #expect(planned == .floating(rect: Rect(x: 320, y: 170, width: 360, height: 260)))
        let tiled = state.plan(
            for: .new(sheetItem("sheet1")), at: Point(x: 500, y: 300), shift: true)
        #expect(tiled?.target?.edge == .fill)

        let added = try #require(state.add(.text("Notes"), label: "Text"))
        #expect(zoneOf(state.layout, added)?.rect == Rect(x: 24, y: 24, width: 280, height: 48))
    }

    @Test func `dragging a seam keeps it under the pointer, and commits one step on release`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let undo = UndoManager()
        session.undoManager = undo
        let state = try newBoard(session)
        let left = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))
        state.drop(
            .new(sheetItem("sheet2")), label: "Sales by category", at: Point(x: 900, y: 300),
            shift: false)
        let seam = try #require(state.splitters.first)
        #expect(seam.horizontal && seam.position == 500)
        #expect(seam.rect == Rect(x: 496, y: 0, width: 8, height: 600))

        let saved = session.workbook
        for delta in [10.0, 63, 137, -42] {
            state.dragSplit(seam, by: delta)
            let moved = try #require(state.splitters.first)
            #expect(abs(moved.position - (500 + delta)) <= 0.5, "the seam lags the pointer")
            #expect(session.workbook == saved, "nothing is committed mid-drag")
        }
        state.endSplit(seam, by: 137)
        #expect(state.draft == nil)
        #expect(abs((rectOf(state.layout, left)?.width ?? 0) - 637) <= 0.5)
        #expect(undo.undoActionName == "Resize Tiles")

        // Escape puts it back where it was
        let committed = session.workbook
        state.dragSplit(try #require(state.splitters.first), by: -300)
        state.endSplit(seam, by: nil)
        #expect(session.workbook == committed)
        #expect(state.draft == nil)
    }

    @Test func `floating tiles move, resize from any handle and nudge with the arrows`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let undo = UndoManager()
        session.undoManager = undo
        let state = try newBoard(session)
        let id = try #require(
            state.drop(.new(.blank), label: "Blank", at: Point(x: 300, y: 200), shift: true))
        let rect = try #require(rectOf(state.layout, id))

        state.dragFloating(id, from: rect, by: Point(x: 40, y: 25), shift: false)
        #expect(rectOf(state.layout, id) == Rect(x: 260, y: 165, width: 160, height: 120))
        state.endFloatingMove(id, from: rect, by: Point(x: 40, y: 25), shift: false)
        let moved = try #require(rectOf(state.layout, id))
        #expect(moved == Rect(x: 260, y: 165, width: 160, height: 120))

        state.dragHandle(.nw, of: id, from: moved, by: Point(x: -20, y: 500))
        let squeezed = try #require(rectOf(state.layout, id))
        #expect(squeezed.height == ResizeHandle.minimum, "the bottom edge stays put")
        #expect(squeezed.y + squeezed.height == moved.y + moved.height)
        state.endHandle(.nw, of: id, from: moved, by: Point(x: -20, y: 0))
        #expect(rectOf(state.layout, id) == Rect(x: 240, y: 165, width: 180, height: 120))

        state.nudge(id, by: Point(x: 1, y: 0))
        state.nudge(id, by: Point(x: 10, y: 0))
        #expect(rectOf(state.layout, id)?.x == 251)
        undo.undo()
        #expect(rectOf(state.layout, id)?.x == 240, "a burst of nudges is one step")
    }

    @Test(arguments: [
        (DashboardSize.fixed(width: 1200, height: 800), Size(width: 1200, height: 800)),
        (.automatic, Size(width: 1000, height: 600)),
        (
            .range(minWidth: 400, minHeight: 300, maxWidth: 900, maxHeight: 500),
            Size(width: 900, height: 500)
        ),
        (
            .range(minWidth: 1100, minHeight: 700, maxWidth: 1600, maxHeight: 900),
            Size(width: 1100, height: 700)
        ),
    ])
    func `fixed, automatic and range sizes`(size: DashboardSize, canvas: Size) async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        state.add(sheetItem("sheet1"), label: "Sales by region")
        state.setSize(size)
        #expect(state.dashboard?.size == size)
        #expect(state.layout.canvas == canvas)
        #expect(state.layout.zones.first?.rect == Rect(size: canvas))
        // Automatic is what a new dashboard has already: no step
        if size != .automatic { #expect(session.lastChange == "Change Dashboard Size") }
    }

    @Test func `text, image, blank, legend and filter tiles`() async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let undo = UndoManager()
        session.undoManager = undo
        session.apply("Filter") { workbook in
            try addFilter(
                workbook, "sheet1",
                Filter(
                    id: "f", field: "category", stage: .dimension,
                    condition: .list(ListCondition(values: ["Technology"], exclude: true))))
        }
        let state = try newBoard(session)
        state.add(sheetItem("sheet1"), label: "Sales by region")
        var ids: [String: Id] = [:]
        for entry in state.objectEntries {
            let item = try #require(entry.item, "\(entry.label) can be added")
            ids[entry.label] = try #require(state.add(item, label: entry.label))
        }
        let kinds = state.layout.zones.map { tileName($0.item, session.workbook) }
        #expect(kinds == ["Sales by region", "Text", "Image", "Blank", "Legend", "Filter"])

        let text = try #require(ids["Text"])
        state.setText(text, "Q")
        state.setText(text, "Q4")
        #expect(
            locateNode(try #require(state.dashboard), text)?.node == itemNode(text, .text("Q4")))
        undo.undo()
        #expect(
            locateNode(try #require(state.dashboard), text)?.node
                == itemNode(text, .text("Dashboard 1")), "typing is one step")

        let image = try #require(ids["Image"])
        state.setImage(image, data: Data([0x89, 0x50, 0x4e, 0x47]), mimeType: "image/png")
        guard case .item(let item)? = locateNode(try #require(state.dashboard), image)?.node,
            case .image(let picture) = item.item
        else {
            Issue.record("not an image tile")
            return
        }
        #expect(picture.src == "data:image/png;base64,iVBORw==")

        // The quick filter offers the field's members and toggles them
        guard case .filterCard(let card)? = state.objectEntries.last?.item else {
            Issue.record("no filter entry")
            return
        }
        #expect(session.filterTitle(card) == "Category")
        let members = try #require(await session.filterMembers(card))
        #expect(members == ["Furniture", "Office Supplies", "Technology"])
        #expect(session.toggleFilterMember(card, "Furniture", all: members))
        #expect(
            findSheet(session.workbook, "sheet1")?.filters.first?.condition
                == .list(ListCondition(values: ["Office Supplies"], exclude: false)))
    }

    @Test func `removing, tiling and floating a tile from its settings`() async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        let a = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))
        let b = try #require(state.add(sheetItem("sheet2"), label: "Sales by category"))
        state.setFloating(b, true)
        #expect(zoneOf(state.layout, b)?.floating == true)
        #expect(session.lastChange == "Float Sales by category")
        state.setFloating(b, false)
        #expect(zoneOf(state.layout, b)?.floating == false)
        state.setShowTitle(a, false)
        guard case .sheet(let sheet)? = zoneOf(state.layout, a)?.item else {
            Issue.record("not a sheet")
            return
        }
        #expect(!sheet.showTitle)
        state.selectedId = b
        state.remove(b)
        #expect(zoneOf(state.layout, b) == nil)
        #expect(state.selectedId == nil)
    }

    @Test func `each sheet tile runs its own pipeline, and an unchanged sheet keeps its result`()
        async throws
    {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let state = try newBoard(session)
        let dashboardId = state.dashboardId
        let a = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))
        let b = try #require(state.add(sheetItem("sheet2"), label: "Sales by category"))
        let twin = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))

        let before = session.queryCount
        let left = try #require(session.tileView(TileRef(dashboardId: dashboardId, nodeId: a)))
        let right = try #require(session.tileView(TileRef(dashboardId: dashboardId, nodeId: b)))
        let again = try #require(session.tileView(TileRef(dashboardId: dashboardId, nodeId: twin)))
        #expect(left !== again, "a tile has its own view, even of the same sheet")
        #expect(await left.settled() == .ready)
        #expect(await right.settled() == .ready)
        #expect(await again.settled() == .ready)
        #expect(left.drawnMarks().count == 4)
        #expect(right.drawnMarks().count == 3)
        // The sheets' own views ran these queries already, so the tiles hit the result cache
        #expect(session.queryCount - before <= 2)

        // A tile has its own size: a new viewport rebuilds its scene, not its neighbour's
        let rightScene = right.contentRevision
        session.setViewport(Viewport(width: 300, height: 200), for: left)
        #expect(left.viewport.width == 300 && right.viewport.width != 300)

        // A layout edit leaves every pipeline alone
        let queries = session.queryCount
        let revisions = (left.revision, right.revision, again.revision)
        state.setShowTitle(a, false)
        #expect((left.revision, right.revision, again.revision) == revisions)

        // Changing Sales by region requeries its two tiles once, and leaves the other alone
        session.apply("Average") { workbook in
            let pill = try #require(findSheet(workbook, "sheet1")?.columns.first?.id)
            return try setAggregation(workbook, "sheet1", pill, .avg)
        }
        #expect(await left.settled() == .ready)
        #expect(await again.settled() == .ready)
        #expect(session.queryCount == queries + 1, "the twin tiles share one run")
        #expect(right.contentRevision == rightScene)
        #expect(right.revision == revisions.1)
        #expect(left.drawnMarks().allSatisfy { $0.values["AVG(Sales)"] != nil })
    }

    @Test func `removing a tile clears its view, and undo draws it again`() async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let undo = UndoManager()
        session.undoManager = undo
        let state = try newBoard(session)
        let a = try #require(state.add(sheetItem("sheet1"), label: "Sales by region"))
        let view = try #require(
            session.tileView(TileRef(dashboardId: state.dashboardId, nodeId: a)))
        #expect(await view.settled() == .ready)
        let queries = session.queryCount
        state.remove(a)
        #expect(view.scene == nil)
        undo.undo()
        #expect(view.phase == .ready, "the result cache answers in the same turn")
        #expect(view.scene != nil)
        #expect(session.queryCount == queries)
    }

    @Test func `deleting the dashboard on screen goes back to the sheet`() async throws {
        let session = try await twoSheetSession()
        defer { Task { await session.close() } }
        let id = try #require(session.newDashboard())
        session.apply("Delete") { try removeDashboard($0, id) }
        #expect(session.activeDashboardId == nil)
        #expect(session.activeSheetId == "sheet1")
    }
}
