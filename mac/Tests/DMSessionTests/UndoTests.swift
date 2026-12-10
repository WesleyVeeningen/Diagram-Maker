import DMCore
import DMSpec
import DMWorkbook
import Foundation
import Testing

@testable import DMSession

/// Undo through the document's `UndoManager`, with no run loop and no window
@MainActor @Suite struct UndoTests {
    /// A session on a workbook with one data source and two sheets, and its undo manager
    func make() throws -> (WorkbookSession, UndoManager, ManualClock) {
        let session = WorkbookSession()
        let undo = UndoManager()
        let clock = ManualClock()
        session.undoManager = undo
        session.now = { clock.now }
        var workbook = createWorkbook()
        let dataSource = try #require(
            openWorkbook(data: Data(contentsOf: specFixture("valid/example-ex7.dmw"))).workbook)
        workbook = dataSource
        session.load(workbook)
        return (session, undo, clock)
    }

    func rename(_ name: String, mergeKey: String? = nil) -> Command {
        Command("Rename Sheet", mergeKey: mergeKey) { workbook in
            var copy = workbook
            copy.sheets[0].name = JSString(name)
            return copy
        }
    }

    @Test func `dispatch registers the inverse and names the step with the command's label`() throws
    {
        let (session, undo, _) = try make()
        let sheetId = try #require(session.activeSheetId)
        let first = session.workbook
        #expect(
            session.dispatch(
                Command("Add Region to Rows") { workbook in
                    try addFieldToShelf(workbook, sheetId, "region", .shelf(.rows), NewPill())
                }) == .changed)
        #expect(undo.undoMenuItemTitle == "Undo Add Region to Rows")
        #expect(session.lastChange == "Add Region to Rows")
        undo.undo()
        #expect(session.workbook == first)
        #expect(undo.redoMenuItemTitle == "Redo Add Region to Rows")
        undo.redo()
        #expect(session.workbook != first)
    }

    @Test func `undo brings back the active sheet, and switching tabs is no step`() throws {
        let (session, undo, _) = try make()
        let ids = session.workbook.order.filter { findSheet(session.workbook, $0) != nil }
        let first = try #require(ids.first)
        session.selectSheet(first)
        #expect(!undo.canUndo)
        let dataSourceId = try #require(session.workbook.dataSources.first?.id)
        session.dispatch(addSheetCommand(dataSourceId: dataSourceId))
        #expect(session.activeSheetId == session.workbook.order.last)
        undo.undo()
        #expect(session.activeSheetId == first)
        undo.redo()
        #expect(session.activeSheetId == session.workbook.order.last)
    }

    @Test func `a command that changes nothing adds no step`() throws {
        let (session, undo, _) = try make()
        #expect(session.dispatch(Command("Nothing") { $0 }) == .unchanged)
        #expect(!undo.canUndo)
        #expect(session.lastChange == nil)
        #expect(session.dispatch(Command("Broken") { _ in throw SpecError("no") }) == .failed)
        #expect(!undo.canUndo)
        // Swap on a sheet with empty shelves, through the real command
        let sheetId = try #require(session.activeSheetId)
        session.apply("Clear") { workbook in
            var copy = workbook
            let index = copy.sheets.firstIndex { $0.id == sheetId }!
            copy.sheets[index].rows = []
            copy.sheets[index].columns = []
            return copy
        }
        undo.removeAllActions()
        #expect(session.dispatch(swapCommand(sheetId: sheetId)) == .unchanged)
        #expect(!undo.canUndo)
    }

    @Test func `the same merge key within 500 ms folds into one step that keeps the first before`()
        throws
    {
        let (session, undo, clock) = try make()
        let original = session.workbook.sheets[0].name
        session.dispatch(rename("A", mergeKey: "name"))
        clock.advance(.milliseconds(400))
        session.dispatch(rename("AB", mergeKey: "name"))
        clock.advance(.milliseconds(400))
        // 800 ms since the first, but 400 since the last: the window slides, as on the web
        session.dispatch(rename("ABC", mergeKey: "name"))
        #expect(session.workbook.sheets[0].name == "ABC")
        undo.undo()
        #expect(session.workbook.sheets[0].name == original)
        #expect(!undo.canUndo)
        undo.redo()
        #expect(session.workbook.sheets[0].name == "ABC")
    }

    @Test func `a repeat after the window, another key, or an undo in between is a new step`()
        throws
    {
        let (session, undo, clock) = try make()
        session.dispatch(rename("A", mergeKey: "name"))
        clock.advance(.milliseconds(501))
        session.dispatch(rename("AB", mergeKey: "name"))
        undo.undo()
        #expect(session.workbook.sheets[0].name == "A")
        undo.undo()
        undo.redo()
        // After an undo and redo the open step is closed
        session.dispatch(rename("AX", mergeKey: "name"))
        undo.undo()
        #expect(session.workbook.sheets[0].name == "A")

        session.dispatch(rename("B", mergeKey: "one"))
        session.dispatch(rename("C", mergeKey: "two"))
        undo.undo()
        #expect(session.workbook.sheets[0].name == "B")
        // A step without a key never merges
        session.dispatch(rename("D"))
        session.dispatch(rename("E"))
        undo.undo()
        #expect(session.workbook.sheets[0].name == "D")
    }

    @Test func `grouping is explicit: each step is one group with no run loop turning`() throws {
        let (session, undo, _) = try make()
        #expect(!undo.groupsByEvent)
        let original = session.workbook.sheets[0].name
        session.dispatch(rename("A"))
        session.dispatch(rename("B"))
        // Two steps, though the event loop never ran between them
        #expect(undo.groupingLevel == 0)
        undo.undo()
        #expect(session.workbook.sheets[0].name == "A")
        undo.undo()
        #expect(session.workbook.sheets[0].name == original)
    }

    @Test func `a caller's own group takes the steps inside it as one`() throws {
        let (session, undo, _) = try make()
        let original = session.workbook.sheets[0].name
        undo.beginUndoGrouping()
        session.dispatch(rename("A"))
        session.dispatch(rename("B"))
        undo.endUndoGrouping()
        undo.undo()
        #expect(session.workbook.sheets[0].name == original)
    }

    @Test
    func `history is not in the file, and twenty edits undone and redone give the same bytes`()
        throws
    {
        let (session, undo, _) = try make()
        let start = saveWorkbookData(session.workbook)
        for index in 1...20 { session.dispatch(rename("Name \(index)")) }
        let end = saveWorkbookData(session.workbook)
        #expect(start != end)
        for _ in 1...20 { undo.undo() }
        #expect(saveWorkbookData(session.workbook) == start)
        #expect(!undo.canUndo)
        for _ in 1...20 { undo.redo() }
        #expect(saveWorkbookData(session.workbook) == end)
        #expect(!undo.canRedo)
        // Nothing of the history is in the bytes
        #expect(!String(decoding: end, as: UTF8.self).contains("Undo"))
    }

    @Test func `holding undo runs at most one query, not one per step`() async throws {
        let (session, view) = try await regionSession()
        let undo = UndoManager()
        session.undoManager = undo
        session.debounce = .milliseconds(30)
        session.addField("sales", to: .columns)
        let pillId = try #require(session.activeSheet?.columns.first?.id)
        for aggregation in [Aggregation.avg, .count, .min, .max, .sum, .avg, .count] {
            session.setAggregation(aggregation, pillId: pillId)
            await view.settled()
        }
        let steps = 8
        let before = session.queryCount
        // The keyboard repeat: every undo lands before the debounce ends
        for _ in 1...steps { undo.undo() }
        #expect(await view.settled() == .ready)
        #expect(session.queryCount - before <= 1)
        for _ in 1...steps { undo.redo() }
        #expect(await view.settled() == .ready)
        #expect(session.queryCount - before <= 2)
        await session.close()
    }
}

/// A clock the test moves by hand
final class ManualClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now = now.advanced(by: duration) }
}

func specFixture(_ path: String) -> URL {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<4 { url.deleteLastPathComponent() }
    return url.appending(path: "fixtures/spec/\(path)")
}
