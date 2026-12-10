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
        #expect(NSClassFromString("PackagedWorkbookDocument") === PackagedWorkbookDocument.self)
        let controller = DocumentController()
        #expect(
            controller.documentClass(forType: UTType.packagedWorkbook.identifier)
                == PackagedWorkbookDocument.self)
        #expect(
            controller.documentClass(forType: UTType.workbook.identifier) == WorkbookDocument.self)
    }

    @Test func `the sample workbook decodes through the strict reader`() {
        let workbook = SampleWorkbook.workbook
        #expect(workbook.sheets.count == 3)
        #expect(workbook.dataSources[0].hierarchies.count == 1)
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

    @Test func `opens both as an editor and owner, each with its document class`() throws {
        let documents = try #require(plist["CFBundleDocumentTypes"] as? [[String: Any]])
        let classes: [String: String] = [
            UTType.workbook.identifier: "WorkbookDocument",
            UTType.packagedWorkbook.identifier: "PackagedWorkbookDocument",
        ]
        let owned = documents.filter { $0["CFBundleTypeRole"] as? String == "Editor" }
        #expect(
            Set(owned.flatMap { $0["LSItemContentTypes"] as? [String] ?? [] })
                == Set(classes.keys))
        for document in owned {
            let type = try #require((document["LSItemContentTypes"] as? [String])?.first)
            #expect(document["LSHandlerRank"] as? String == "Owner")
            #expect(document["NSDocumentClass"] as? String == classes[type])
        }
        // Data files are viewed, never owned: opening one starts a workbook
        let viewers = documents.filter { $0["CFBundleTypeRole"] as? String == "Viewer" }
        #expect(!viewers.isEmpty)
        for viewer in viewers { #expect(viewer["LSHandlerRank"] as? String == "Alternate") }
    }

    @Test func `the Swift type constants match the plist`() {
        #expect(UTType.workbook.identifier == "app.diagrammaker.workbook")
        #expect(UTType.packagedWorkbook.identifier == "app.diagrammaker.packaged-workbook")
    }
}
