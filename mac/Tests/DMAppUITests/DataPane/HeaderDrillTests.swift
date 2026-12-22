import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Drilling from a chart header: the header's depth picks the discrete pill on its shelf, and the
/// header's menu runs the same one-step drill as the pill's + / −
@MainActor @Suite struct HeaderDrillTests {
    /// Region on Rows (a hierarchy's top level) next to SUM(Sales) on Columns
    private func sessionWithRegion() throws -> (FakeSession, UndoManager) {
        let (session, _, undo) = dataPaneSession()
        let sheetId = try #require(session.activeSheetId)
        var workbook = session.workbook
        let sheet = try #require(findSheet(workbook, sheetId))
        for pill in sheet.rows + sheet.columns {
            workbook = try removeField(workbook, sheetId, pill.id)
        }
        workbook = try addFieldToShelf(workbook, sheetId, "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, sheetId, "sales", .shelf(.columns))
        let fresh = FakeSession(workbook: workbook, undoManager: undo)
        fresh.selectSheet(sheetId)
        return (fresh, undo)
    }

    @Test func `a header belongs to the discrete pill at its depth on its shelf`() throws {
        let (session, _) = try sessionWithRegion()
        let sheet = try #require(session.activeSheet)
        let dataSource = try #require(session.activeDataSource)
        let region = sheet.rows[0].id
        #expect(headerPill(sheet, dataSource, side: .row, depth: 0) == region)
        // No second level yet, and Columns holds only a continuous pill
        #expect(
            headerPill(sheet, dataSource, side: .row, depth: 1) == nil)
        #expect(headerPill(sheet, dataSource, side: .col, depth: 0) == nil)
    }

    @Test func `the header menu drills down, then up, one undo step each`() throws {
        let (session, undo) = try sessionWithRegion()
        let down = try #require(headerDrillMenu(session, side: .row, depth: 0)?.items.first)
        #expect(down.title == "Drill Down")
        inEvent(undo) { _ = down.target?.perform(down.action) }
        #expect(session.activeSheet?.rows.count == 2)

        let up = try #require(headerDrillMenu(session, side: .row, depth: 0)?.items.first)
        #expect(up.title == "Drill Up")
        inEvent(undo) { _ = up.target?.perform(up.action) }
        #expect(session.activeSheet?.rows.count == 1)
        #expect(undoDepth(undo) == 2)
    }
}
