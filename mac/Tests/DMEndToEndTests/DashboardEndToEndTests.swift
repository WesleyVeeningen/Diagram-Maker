import AppKit
import DMCore
import DMDashboard
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The dashboard editor's definition of done (#103), through the objects the window drives: a
/// new `WorkbookDocument`, its session, the drop rules for the shelves, the dashboard state for
/// the canvas drops, one pipeline per tile, DuckDB, the scene and the Core Graphics backend.
@MainActor @Suite(.serialized) struct DashboardEndToEndTests {
    /// Region -> the number a mark holds under `caption`, keyed by the mark's first key
    func values(_ marks: [DrawnMark], _ caption: String) -> [String: Double] {
        var out: [String: Double] = [:]
        for mark in marks {
            guard case .string(let member)? = mark.key.first,
                case .number(let value)? = mark.values[caption]
            else { continue }
            out[member.string] = value
        }
        return out
    }

    func expectSums(
        _ drawn: [String: Double], _ truth: CSVTruth,
        sourceLocation: SourceLocation = #_sourceLocation
    ) {
        #expect(drawn.keys.sorted() == truth.regions, sourceLocation: sourceLocation)
        for member in truth.regions {
            let expected = truth.sales(member)
            let actual = drawn[member] ?? .nan
            #expect(
                abs(actual - expected) <= max(1e-9 * abs(expected), 1e-6),
                "\(member): drew \(actual), the CSV sums to \(expected)",
                sourceLocation: sourceLocation)
        }
    }

    @Test func `two sheets side by side on a dashboard draw the sums of the CSV`() async throws {
        let headless = Headless()
        let byRegion = try CSVTruth.read(ordersURL, dimension: "region")
        let byCategory = try CSVTruth.read(ordersURL, dimension: "category")
        #expect(byRegion.regions.count == 4 && byCategory.regions.count == 3)

        let document = WorkbookDocument()
        let session = document.session
        try await session.openDataFile(ordersURL)

        // Sheet 1: Region on Rows, Sales on Columns, the drops the pill gesture makes
        #expect(session.drop(.field("region"), on: .shelf(.rows), slot: nil).isAccepted)
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
        // Sheet 2 from Worksheet › New Worksheet: Category on Rows, Sales on Columns
        let newWorksheet = try #require(CommandTable.row(.newWorksheet)?.perform)
        newWorksheet(session)
        #expect(session.activeSheetId == "sheet2")
        #expect(session.drop(.field("category"), on: .shelf(.rows), slot: nil).isAccepted)
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)

        // A new dashboard; the pane lists both sheets
        let dashboardId = try #require(session.newDashboard())
        let state = session.dashboardState(for: dashboardId)
        state.viewport = DMDashboard.Size(width: 1100, height: 640)
        let entries = state.sheetEntries
        #expect(entries.map(\.label) == ["Sheet 1", "Sheet 2"])

        // Drag Sheet 1 onto the empty canvas, then Sheet 2 onto its right half: the indicator
        // shows each tile's rectangle before the drop, and the drop lands exactly there
        state.beginDrag(.new(try #require(entries[0].item)), label: entries[0].label)
        state.moveDrag(to: DMDashboard.Point(x: 300, y: 300), shift: false)
        let firstPlan = try #require(state.plan)
        let left = try #require(state.endDrag())
        state.beginDrag(.new(try #require(entries[1].item)), label: entries[1].label)
        state.moveDrag(to: DMDashboard.Point(x: 1050, y: 320), shift: false)
        let secondPlan = try #require(state.plan)
        let right = try #require(state.endDrag())
        #expect(firstPlan.rect == DMDashboard.Rect(x: 0, y: 0, width: 1100, height: 640))
        #expect(secondPlan.rect == DMDashboard.Rect(x: 550, y: 0, width: 550, height: 640))
        #expect(rectOf(state.layout, right) == secondPlan.rect)
        #expect(rectOf(state.layout, left) == DMDashboard.Rect(x: 0, y: 0, width: 550, height: 640))

        // Each tile runs its own pipeline and draws the CSV's numbers
        let leftView = try #require(
            session.tileView(TileRef(dashboardId: dashboardId, nodeId: left)))
        let rightView = try #require(
            session.tileView(TileRef(dashboardId: dashboardId, nodeId: right)))
        session.setViewport(Viewport(width: 520, height: 590), for: leftView)
        session.setViewport(Viewport(width: 520, height: 590), for: rightView)
        #expect(await leftView.settled() == .ready)
        #expect(await rightView.settled() == .ready)
        let regionBars = leftView.drawnMarks()
        let categoryBars = rightView.drawnMarks()
        #expect(regionBars.count == 4 && regionBars.allSatisfy { $0.kind == .rect })
        #expect(categoryBars.count == 3 && categoryBars.allSatisfy { $0.kind == .rect })
        expectSums(values(regionBars, "SUM(Sales)"), byRegion)
        expectSums(values(categoryBars, "SUM(Sales)"), byCategory)

        // A change to Sheet 2 leaves Sheet 1's tile and its result alone
        let leftRevision = leftView.contentRevision
        session.selectSheet("sheet2")
        let pill = try #require(session.activeSheet?.columns.first?.id)
        #expect(session.setAggregation(.count, pillId: pill))
        #expect(await rightView.settled() == .ready)
        #expect(leftView.contentRevision == leftRevision)
        expectSums(values(leftView.drawnMarks(), "SUM(Sales)"), byRegion)

        // The dashboard is saved in the workbook, and opens again with the same layout
        let saved = try #require(session.workbook.dashboards.first)
        let reopened = WorkbookSession(workbook: session.workbook)
        #expect(reopened.workbook.dashboards.first == saved)

        session.selectDashboard(dashboardId)
        let png = try ShellSnapshot.render(
            document, size: CGSize(width: 1440, height: 860), appearance: .aqua)
        Output.attach(png, named: "dashboard-two-sheets.png")
        for view in [leftView, rightView] {
            if let image = view.image().flatMap(Output.png) {
                Output.attach(image, named: "dashboard-tile-\(view.tile?.nodeId.string ?? "").png")
            }
        }
        headless.check()
        await session.close()
    }
}
