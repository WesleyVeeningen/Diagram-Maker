import AppKit
import DMSpec
import DMWorkbook
import Foundation
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

/// The AppKit lifecycle pieces, made and used with no window
@MainActor @Suite struct WorkbookDocumentTests {
    @Test func `a document reads and writes a .dmw with no window`() throws {
        let document = WorkbookDocument()
        let data = try Data(contentsOf: Fixtures.url("fixtures/spec/valid/example-ex7.dmw"))
        try document.read(from: data, ofType: UTType.workbook.identifier)
        #expect(document.session.workbook == openWorkbook(data: data).workbook)
        #expect(document.windowControllers.isEmpty)

        let written = try document.data(ofType: UTType.workbook.identifier)
        #expect(openWorkbook(data: written).workbook == document.session.workbook)
    }

    @Test func `an edit marks the document as changed, and undo takes it back`() throws {
        let document = WorkbookDocument()
        try document.read(
            from: saveWorkbookData(SampleWorkbook.workbook), ofType: UTType.workbook.identifier)
        let undo = try #require(document.undoManager)
        undo.groupsByEvent = false
        undo.beginUndoGrouping()
        document.session.drop(.field("region"), on: .shelf(.columns), slot: nil)
        undo.endUndoGrouping()
        // NSDocument hears about undo groups through notifications delivered on the run loop
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        #expect(document.isDocumentEdited)
        #expect(undo.undoMenuItemTitle == "Undo Add Region to Columns")
        undo.undo()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        #expect(!document.isDocumentEdited)
    }

    @Test func `a new document is blank until a data file is opened into it`() {
        let document = WorkbookDocument()
        #expect(document.session.workbook == createWorkbook())
        #expect(document.isBlank)
        #expect(document.session.activeSheetId == nil)
    }

    @Test func `a file that isn't a workbook is refused with the reader's message`() {
        let document = WorkbookDocument()
        #expect(throws: WorkbookDocumentError.self) {
            try document.read(from: Data("{".utf8), ofType: UTType.workbook.identifier)
        }
        #expect(throws: WorkbookDocumentError.self) {
            try document.read(from: Data(), ofType: UTType.packagedWorkbook.identifier)
        }
    }

    @Test func `the document controller picks WorkbookDocument for both types`() {
        #expect(WorkbookDocument.isNativeType(UTType.workbook.identifier))
        #expect(WorkbookDocument.isNativeType(UTType.packagedWorkbook.identifier))
        #expect(!WorkbookDocument.isNativeType("public.plain-text"))
        #expect(WorkbookDocument.autosavesInPlace)
        #expect(NSClassFromString("WorkbookDocument") === WorkbookDocument.self)
    }

    @Test func `the sample workbook decodes through the strict reader`() {
        let workbook = SampleWorkbook.workbook
        #expect(workbook.sheets.count == 3)
        #expect(workbook.dataSources[0].hierarchies.count == 1)
    }
}

/// The menu bar, checked through the command table it is built from
@MainActor @Suite struct MainMenuTests {
    func command(_ menu: String, _ title: String) -> MenuCommand? {
        MainMenu.table.first { $0.title == menu }?.items.lazy.compactMap { item -> MenuCommand? in
            if case .command(let command) = item, command.title == title { return command }
            return nil
        }.first
    }

    @Test func `the menus are the app menu, File, Edit, View, Window and Help`() {
        #expect(
            MainMenu.table.map(\.title) == [
                "Diagram Maker", "File", "Edit", "View", "Window", "Help",
            ])
    }

    nonisolated static let command: UInt = NSEvent.ModifierFlags.command.rawValue
    nonisolated static let shift: UInt = NSEvent.ModifierFlags([.command, .shift]).rawValue
    nonisolated static let control: UInt = NSEvent.ModifierFlags([.command, .control]).rawValue

    @Test(arguments: [
        ("File", "New", "n", command), ("File", "Open…", "o", command),
        ("File", "Close", "w", command), ("File", "Save…", "s", command),
        ("File", "Duplicate", "s", shift), ("Edit", "Undo", "z", command),
        ("Edit", "Redo", "z", shift), ("Edit", "Find Field", "f", command),
        ("View", "Hide Data Pane", "s", control), ("View", "Enter Full Screen", "f", control),
        ("Window", "Minimize", "m", command), ("Diagram Maker", "Settings…", ",", command),
        ("Diagram Maker", "Quit Diagram Maker", "q", command),
    ])
    func `key equivalents follow the Mac`(menu: String, title: String, key: String, modifiers: UInt)
        throws
    {
        let command = try #require(command(menu, title))
        #expect(command.key == key)
        #expect(command.modifiers.rawValue == modifiers)
        #expect(command.action != nil)
    }

    @Test func `no two commands share a shortcut`() {
        var seen = Set<String>()
        for menu in MainMenu.table {
            for case .command(let command) in menu.items where !command.key.isEmpty {
                let shortcut = "\(command.modifiers.rawValue)-\(command.key)"
                #expect(!seen.contains(shortcut), "\(command.title) reuses a shortcut")
                seen.insert(shortcut)
            }
        }
    }

    @Test func `the built menu has Open Recent and every command`() throws {
        let bar = MainMenu.build()
        let file = try #require(bar.item(withTitle: "File")?.submenu)
        let recent = try #require(file.item(withTitle: "Open Recent")?.submenu)
        #expect(
            recent.item(withTitle: "Clear Menu")?.action == #selector(
                NSDocumentController.clearRecentDocuments(_:)))
        let undo = try #require(bar.item(withTitle: "Edit")?.submenu?.item(withTitle: "Undo"))
        #expect(undo.keyEquivalent == "z")
    }

    @Test func `the view commands reach the window controller`() {
        let actions = [
            #selector(WorkbookWindowController.toggleDataPane(_:)),
            #selector(WorkbookWindowController.toggleCards(_:)),
            #selector(WorkbookWindowController.findField(_:)),
        ]
        for action in actions {
            #expect(WorkbookWindowController.instancesRespond(to: action))
        }
    }
}

/// A static check of App/Info.plist: the file types of architecture §8.3
@Suite struct InfoPlistTests {
    let plist: [String: Any]

    init() throws {
        let url = Fixtures.url("mac/App/Info.plist")
        let data = try Data(contentsOf: url)
        plist = try #require(
            try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    }

    @Test func `exports both workbook types with the placeholder prefix`() throws {
        let types = try #require(plist["UTExportedTypeDeclarations"] as? [[String: Any]])
        let byId = Dictionary(
            uniqueKeysWithValues: types.map { ($0["UTTypeIdentifier"] as? String ?? "", $0) })

        let dmw = try #require(byId["app.diagrammaker.workbook"])
        #expect(dmw["UTTypeConformsTo"] as? [String] == ["public.json"])
        #expect(
            (dmw["UTTypeTagSpecification"] as? [String: Any])?["public.filename-extension"]
                as? [String] == ["dmw"])

        let dmwx = try #require(byId["app.diagrammaker.packaged-workbook"])
        #expect(dmwx["UTTypeConformsTo"] as? [String] == ["public.data"])
        #expect(
            (dmwx["UTTypeTagSpecification"] as? [String: Any])?["public.filename-extension"]
                as? [String] == ["dmwx"])
    }

    @Test func `opens both as an editor and owner, with WorkbookDocument`() throws {
        let documents = try #require(plist["CFBundleDocumentTypes"] as? [[String: Any]])
        let contentTypes = documents.flatMap { $0["LSItemContentTypes"] as? [String] ?? [] }
        #expect(
            Set(contentTypes) == [UTType.workbook.identifier, UTType.packagedWorkbook.identifier])
        for document in documents {
            #expect(document["CFBundleTypeRole"] as? String == "Editor")
            #expect(document["LSHandlerRank"] as? String == "Owner")
            #expect(document["NSDocumentClass"] as? String == "WorkbookDocument")
        }
    }

    @Test func `the Swift type constants match the plist`() {
        #expect(UTType.workbook.identifier == "app.diagrammaker.workbook")
        #expect(UTType.packagedWorkbook.identifier == "app.diagrammaker.packaged-workbook")
    }
}
