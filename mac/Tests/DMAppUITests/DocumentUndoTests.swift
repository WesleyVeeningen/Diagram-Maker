import AppKit
import DMSession
import DMSpec
import DMWorkbook
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

@MainActor @Suite struct DocumentUndoTests {
    @Test
    func `the document's edited state follows the undo manager, with no group of the test's own`()
        throws
    {
        let document = WorkbookDocument()
        try document.read(
            from: saveWorkbookData(SampleWorkbook.workbook), ofType: UTType.workbook.identifier)
        let undo = try #require(document.undoManager)
        let session = document.session
        let sheetId = try #require(session.activeSheetId)
        #expect(!document.isDocumentEdited)

        session.dispatch(swapOrAdd(sheetId))
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        #expect(document.isDocumentEdited)
        #expect(undo.undoMenuItemTitle == "Undo Add Region to Rows")

        undo.undo()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        #expect(!document.isDocumentEdited)
        undo.redo()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        #expect(document.isDocumentEdited)
    }

    func swapOrAdd(_ sheetId: Id) -> Command {
        Command("Add Region to Rows") { workbook in
            try addFieldToShelf(workbook, sheetId, "region", .shelf(.rows), NewPill())
        }
    }
}
