import AppKit
import DMCore
import DMDashboard
import DMSession
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// The dashboard editor in the real shell, on orders.csv through DuckDB, light and dark, drawn
/// offscreen and compared with the committed images. Every tile's query has answered before the
/// shell is drawn, so the images hold the charts and never a loading state.
@MainActor @Suite(.serialized) struct DashboardSnapshotTests {
    nonisolated static let themes: [(String, NSAppearance.Name)] = [
        ("light", .aqua), ("dark", .darkAqua),
    ]

    /// Two sheets side by side: Sales by region and Sales by category
    func twoSheets() async throws -> (WorkbookSession, DashboardState) {
        let session = WorkbookSession()
        session.debounce = .zero
        session.today = { "2026-01-01" }
        try await session.openDataFile(Fixtures.url("fixtures/orders.csv"))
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
        let id = try #require(session.newDashboard())
        let state = session.dashboardState(for: id)
        state.viewport = DMDashboard.Size(width: 995, height: 688)
        let entries = state.sheetEntries
        state.add(try #require(entries[0].item), label: entries[0].label)
        // The second sheet dropped on the right edge of the first, as the pane's drag would
        _ = state.drop(
            .new(try #require(entries[1].item)), label: entries[1].label,
            at: DMDashboard.Point(x: 980, y: 344), shift: false)
        state.selectedId = nil
        try await settle(session, state)
        return (session, state)
    }

    /// Every tile's view made and its query answered, and every quick filter's members fetched
    func settle(_ session: WorkbookSession, _ state: DashboardState) async throws {
        for zone in state.layout.zones {
            let tile = TileRef(dashboardId: state.dashboardId, nodeId: zone.nodeId)
            await session.tileView(tile)?.settled()
            if case .filterCard(let card) = zone.item { await state.loadMembers(card) }
        }
    }

    func shell(_ session: WorkbookSession) -> ShellView {
        ShellView(controller: DragController(session: session), layout: ShellLayout())
    }

    /// Drawn twice: the first pass tells each tile its size and appearance, the tiles answer,
    /// and the second pass draws what they answered
    func render(
        _ session: WorkbookSession, _ state: DashboardState, size: CGSize,
        appearance: NSAppearance.Name, prepare: (() -> Void)? = nil
    ) async throws -> NSBitmapImageRep {
        _ = try Snapshot.render(shell(session), size: size, appearance: appearance)
        try await settle(session, state)
        return try Snapshot.render(
            shell(session), size: size, appearance: appearance, prepare: prepare)
    }

    @Test(arguments: themes)
    func `a two-sheet dashboard`(theme: String, appearance: NSAppearance.Name) async throws {
        let (session, state) = try await twoSheets()
        let bitmap = try await render(
            session, state, size: CGSize(width: 1280, height: 800), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "dashboard-two-sheets-\(theme)")
        let zones = state.layout.zones
        #expect(zones.count == 2)
        #expect(zones.count == 2 && zones[0].rect.y == zones[1].rect.y)
        await session.close()
    }

    /// A text object held over the bottom of Sales by category: the wash is the exact
    /// rectangle it will take
    @Test(arguments: themes)
    func `a sheet in flight over the canvas`(theme: String, appearance: NSAppearance.Name)
        async throws
    {
        let (session, state) = try await twoSheets()
        let bitmap = try await render(
            session, state, size: CGSize(width: 1280, height: 800), appearance: appearance
        ) {
            state.beginDrag(.new(.text("Notes")), label: "Text")
            state.moveDrag(to: DMDashboard.Point(x: 760, y: 660), shift: false)
        }
        let plan = try #require(state.plan)
        #expect(plan.target?.edge == .bottom)
        try Snapshot.assertMatches(bitmap, named: "dashboard-dragging-\(theme)")
        state.cancelDrag()
        await session.close()
    }

    /// The Sales overview example: three sheets, a title, a legend, a quick filter and a
    /// parameter control on a fixed 1200 × 800 dashboard
    @Test(arguments: themes)
    func `the Sales overview example`(theme: String, appearance: NSAppearance.Name) async throws {
        let session = WorkbookSession(workbook: dashboardExample.workbook)
        session.debounce = .zero
        session.today = { "2026-01-01" }
        try await session.attachData(Fixtures.url("fixtures/orders.csv"), to: "orders")
        session.selectDashboard("dashboard1")
        let state = session.dashboardState(for: "dashboard1")
        state.viewport = DMDashboard.Size(width: 1215, height: 808)
        #expect(state.layout.canvas == DMDashboard.Size(width: 1200, height: 800))
        try await settle(session, state)
        let bitmap = try await render(
            session, state, size: CGSize(width: 1500, height: 920), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "dashboard-sales-overview-\(theme)")
        await session.close()
    }
}
