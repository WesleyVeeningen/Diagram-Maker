import AppKit
import DMCore
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Testing

@testable import DMAppUI

/// The menu bar, checked through the command table it is built from. No key event is sent.
@MainActor @Suite struct MainMenuTests {
    func command(_ menu: String, _ title: String) -> MenuCommand? {
        MainMenu.table.first { $0.title == menu }?.items.flatMap(\.commands)
            .first { $0.title == title }
    }

    nonisolated static let command: UInt = NSEvent.ModifierFlags.command.rawValue
    nonisolated static let shift: UInt = NSEvent.ModifierFlags([.command, .shift]).rawValue
    nonisolated static let control: UInt = NSEvent.ModifierFlags([.command, .control]).rawValue
    nonisolated static let option: UInt = NSEvent.ModifierFlags([.command, .option]).rawValue

    @Test func `the menus are the app menu and the Mac's order, with the Tableau menus in between`()
    {
        #expect(
            MainMenu.table.map(\.title) == [
                "Diagram Maker", "File", "Edit", "Data", "Worksheet", "Dashboard", "Story",
                "Analysis", "Format", "View", "Window", "Help",
            ])
    }

    @Test func `the File menu has every item of the plan`() {
        let titles = MainMenu.table[1].items.flatMap(\.commands).map(\.title)
        for title in [
            "New", "Open…", "Close", "Save…", "Duplicate", "Rename…", "Move To…",
            "Revert To Saved", "Connect to Data…", "PNG Image…", "SVG Image…", "PDF…",
            "Data as CSV…", "Share…", "Page Setup…", "Print…",
        ] {
            #expect(titles.contains(title), "File is missing \(title)")
        }
    }

    @Test(arguments: [
        ("File", "New", "n", command), ("File", "Open…", "o", command),
        ("File", "Close", "w", command), ("File", "Save…", "s", command),
        ("File", "Duplicate", "s", shift), ("File", "Print…", "p", command),
        ("Edit", "Undo", "z", command), ("Edit", "Redo", "z", shift),
        ("Edit", "Find Field", "f", command), ("Worksheet", "Swap Rows and Columns", "w", shift),
        ("Worksheet", "New Worksheet", "n", option), ("Worksheet", "Duplicate Sheet", "d", command),
        ("View", "Hide Data Pane", "s", control), ("View", "Show Show Me", "1", command),
        ("View", "Enter Full Screen", "f", control), ("Window", "Minimize", "m", command),
        ("Diagram Maker", "Settings…", ",", command),
        ("Diagram Maker", "Quit Diagram Maker", "q", command),
    ])
    func `key equivalents follow the Mac, and the web's keys where the Mac has no answer`(
        menu: String, title: String, key: String, modifiers: UInt
    ) throws {
        let command = try #require(command(menu, title))
        #expect(command.key == key)
        #expect(command.modifiers.rawValue == modifiers)
    }

    @Test func `no two commands share a shortcut`() {
        var seen = Set<String>()
        for menu in MainMenu.table {
            for command in menu.items.flatMap(\.commands) where !command.key.isEmpty {
                let shortcut = "\(command.modifiers.rawValue)-\(command.key)"
                #expect(!seen.contains(shortcut), "\(command.title) reuses a shortcut")
                seen.insert(shortcut)
            }
        }
    }

    @Test func `command ids are unique`() {
        let ids = MainMenu.table.flatMap { $0.items.flatMap(\.commands) }.compactMap(\.id)
        #expect(Set(ids).count == ids.count)
        for id in CommandID.allCases { #expect(CommandTable.row(id) != nil, "\(id) has no row") }
    }

    @Test func `commands of later issues are in the menus and disabled`() throws {
        let later: [CommandID] = [
            .connectToData, .exportPNG, .exportCSV, .share, .print, .newDataSource,
            .duplicateSheet, .clearSheet, .newDashboard, .newStory, .aggregateMeasures,
            .createCalculatedField, .formatFont, .showMe, .presentationMode,
        ]
        let (session, _) = try loaded()
        for id in later {
            let row = try #require(CommandTable.row(id))
            #expect(row.isPlaceholder)
            #expect(!row.isEnabled(CommandContext(session: session)), "\(row.title) is enabled")
        }
    }

    @Test func `the Format menu is all later issues`() {
        let format = MainMenu.table.first { $0.title == "Format" }
        #expect(format?.items.flatMap(\.commands).allSatisfy(\.isPlaceholder) == true)
    }

    // MARK: Enabled rules and actions

    func loaded() throws -> (WorkbookSession, UndoManager) {
        let session = WorkbookSession()
        let undo = UndoManager()
        session.undoManager = undo
        session.load(SampleWorkbook.workbook)
        return (session, undo)
    }

    @Test func `with no document, every session command is disabled`() throws {
        let none = CommandContext(session: nil)
        for id in [CommandID.newWorksheet, .swapRowsColumns, .previousSheet, .nextSheet, .undo] {
            #expect(try #require(CommandTable.row(id)).isEnabled(none) == false)
        }
    }

    @Test func `Swap Rows and Columns is enabled with a shelf filled and swaps as one step`() throws
    {
        let (session, undo) = try loaded()
        let swap = try #require(CommandTable.row(.swapRowsColumns))
        let sheetId = try #require(session.activeSheetId)
        // Empty the shelves of the active sheet: disabled
        session.apply("Clear") { workbook in
            var copy = workbook
            let index = copy.sheets.firstIndex { $0.id == sheetId }!
            copy.sheets[index].rows = []
            copy.sheets[index].columns = []
            return copy
        }
        #expect(!swap.isEnabled(CommandContext(session: session)))

        session.dispatch(
            Command("Add Region to Rows") { workbook in
                try addFieldToShelf(workbook, sheetId, "region", .shelf(.rows), NewPill())
            })
        let context = CommandContext(session: session)
        #expect(swap.isEnabled(context))
        let rows = try #require(session.activeSheet).rows
        swap.perform?(session)
        let after = try #require(session.activeSheet)
        #expect(after.columns == rows && after.rows.isEmpty)
        #expect(undo.undoActionName == "Swap Rows and Columns")
        #expect(undo.undoMenuItemTitle == "Undo Swap Rows and Columns")
    }

    @Test func `New Worksheet adds a sheet, shows it, and one undo removes it`() throws {
        let (session, undo) = try loaded()
        let count = session.workbook.sheets.count
        let row = try #require(CommandTable.row(.newWorksheet))
        #expect(row.isEnabled(CommandContext(session: session)))
        let active = session.activeSheetId
        row.perform?(session)
        #expect(session.workbook.sheets.count == count + 1)
        #expect(session.activeSheetId == session.workbook.order.last)
        undo.undo()
        #expect(session.workbook.sheets.count == count)
        #expect(session.activeSheetId == active)
    }

    @Test func `Next and Previous Sheet follow the tabs, without wrapping`() throws {
        let (session, _) = try loaded()
        let previous = try #require(CommandTable.row(.previousSheet))
        let next = try #require(CommandTable.row(.nextSheet))
        let ids = session.workbook.order.filter { findSheet(session.workbook, $0) != nil }
        try #require(ids.count > 1)
        session.selectSheet(ids[0])
        #expect(!previous.isEnabled(CommandContext(session: session)))
        #expect(next.isEnabled(CommandContext(session: session)))
        next.perform?(session)
        #expect(session.activeSheetId == ids[1])
        previous.perform?(session)
        #expect(session.activeSheetId == ids[0])
        session.selectSheet(ids[ids.count - 1])
        #expect(!next.isEnabled(CommandContext(session: session)))
    }

    @Test func `Undo and Redo are titled by the last step and enabled by the manager`() throws {
        let (session, undo) = try loaded()
        let undoRow = try #require(CommandTable.row(.undo))
        let redoRow = try #require(CommandTable.row(.redo))
        var context = CommandContext(session: session)
        #expect(!undoRow.isEnabled(context))
        #expect(undoRow.displayTitle(context) == "Undo")

        let sheetId = try #require(session.activeSheetId)
        session.dispatch(
            Command("Add Region to Rows") { workbook in
                try addFieldToShelf(workbook, sheetId, "region", .shelf(.rows), NewPill())
            })
        context = CommandContext(session: session)
        #expect(undoRow.isEnabled(context))
        #expect(undoRow.displayTitle(context) == "Undo Add Region to Rows")
        #expect(!redoRow.isEnabled(context))
        undo.undo()
        #expect(redoRow.isEnabled(context))
        #expect(redoRow.displayTitle(context) == "Redo Add Region to Rows")
    }

    @Test func `Undo and Redo go down the responder chain, so text fields keep their own`() throws {
        for id in [CommandID.undo, .redo] {
            let row = try #require(CommandTable.row(id))
            #expect(row.perform == nil)
            #expect(row.action == Selector(id == .undo ? "undo:" : "redo:"))
        }
    }

    // MARK: Built menus, toolbar, context menus

    @Test func `the built menu has Open Recent, submenus and the table's items`() throws {
        let bar = MainMenu.build()
        let file = try #require(bar.item(withTitle: "File")?.submenu)
        let recent = try #require(file.item(withTitle: "Open Recent")?.submenu)
        #expect(
            recent.item(withTitle: "Clear Menu")?.action == #selector(
                NSDocumentController.clearRecentDocuments(_:)))
        #expect(file.item(withTitle: "Export")?.submenu?.items.count == 4)
        let undo = try #require(bar.item(withTitle: "Edit")?.submenu?.item(withTitle: "Undo"))
        #expect(undo.keyEquivalent == "z")
        let swap = try #require(
            bar.item(withTitle: "Worksheet")?.submenu?.item(withTitle: "Swap Rows and Columns"))
        #expect(swap.action == #selector(CommandRouter.perform(_:)))
        #expect(swap.target === CommandRouter.shared)
    }

    @Test func `the router validates a menu item from the table's rule`() throws {
        let item = try #require(
            CommandTable.row(.swapRowsColumns).map(CommandTable.menuItem))
        // No document in front, so the rule says no
        #expect(!CommandRouter.shared.validateMenuItem(item))
    }

    @Test func `the toolbar and a context menu are made from the same rows`() throws {
        let item = try #require(CommandTable.toolbarItem(.swapRowsColumns))
        #expect(item.itemIdentifier.rawValue == "swapRowsColumns")
        #expect(item.label == "Swap Rows and Columns")
        #expect(item.target === CommandRouter.shared)
        let menu = CommandTable.contextMenu([.swapRowsColumns, .newWorksheet])
        #expect(menu.items.map(\.title) == ["Swap Rows and Columns", "New Worksheet"])
        // A later row has no toolbar item
        #expect(CommandTable.toolbarItem(.share) == nil)
    }

    @Test func `the view commands reach the window controller`() {
        for action in [
            #selector(WorkbookWindowController.toggleDataPane(_:)),
            #selector(WorkbookWindowController.toggleCards(_:)),
            #selector(WorkbookWindowController.findField(_:)),
        ] {
            #expect(WorkbookWindowController.instancesRespond(to: action))
        }
    }

    // MARK: Keyboard never animates

    @Test func `an action from the keyboard never animates, and neither does Reduce Motion`() {
        #expect(ActionOrigin(eventType: .keyDown) == .keyboard)
        #expect(ActionOrigin(eventType: .leftMouseUp) == .pointer)
        #expect(ActionOrigin(eventType: nil) == .pointer)
        #expect(!ActionOrigin.keyboard.animates(reduceMotion: false))
        #expect(!ActionOrigin.pointer.animates(reduceMotion: true))
        #expect(ActionOrigin.pointer.animates(reduceMotion: false))
    }

    @Test func `the router runs a row from the keyboard and from the pointer`() throws {
        let (session, undo) = try loaded()
        let row = try #require(CommandTable.row(.newWorksheet))
        CommandRouter.shared.run(row, on: session, origin: .keyboard)
        #expect(undo.undoActionName == "Add sheet")
        CommandRouter.shared.run(row, on: session, origin: .pointer)
        #expect(undo.canUndo)
        // A disabled row does nothing
        let before = session.workbook
        let share = try #require(CommandTable.row(.share))
        CommandRouter.shared.run(share, on: session, origin: .pointer)
        #expect(session.workbook == before)
    }
}
