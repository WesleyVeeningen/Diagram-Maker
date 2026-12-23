import AppKit
import DMCore
import DMSession
import DMSpec
import Foundation
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

/// Files dragged from Finder (#105). A drag can't be made without a window, so the drop handler
/// is called with file URLs, as the window's drop destination calls it (architecture §10.4).
/// Documents are opened with `display: false`: nothing is shown and nothing is registered.
@MainActor @Suite(.serialized) struct FileDropTests {
    let folder: URL
    var ordersCSV: URL { Fixtures.url("fixtures/orders.csv") }
    var packaged: URL { Fixtures.url("fixtures/compat/mac/mac-sales-by-region.dmwx") }
    var workbookFile: URL { Fixtures.url("fixtures/compat/mac/mac-sales-by-region.dmw") }

    init() throws {
        folder = FileManager.default.temporaryDirectory.appending(
            path: "dm-drop-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    func cleanup() { try? FileManager.default.removeItem(at: folder) }

    func copy(_ url: URL, as name: String) throws -> URL {
        let target = folder.appending(path: name)
        try FileManager.default.copyItem(at: url, to: target)
        return target
    }

    /// A workbook on orders.csv, in a document so edits register on its undo manager
    func documentWithData() async throws -> WorkbookDocument {
        let document = WorkbookDocument()
        try await document.session.openDataFile(ordersCSV)
        return document
    }

    /// The drop hands the file to a task: wait for it to be read
    func waitUntil(_ done: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(10)
        while !done(), clock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        #expect(done())
    }

    // MARK: Deciding

    @Test func `workbooks open, and the first data file goes to the window`() async throws {
        let session = WorkbookSession()
        let text = folder.appending(path: "notes.txt")
        let actions = FileDrop.actions(
            for: [text, workbookFile, ordersCSV, packaged, ordersCSV], in: session)
        #expect(
            actions == [
                .openWorkbooks([workbookFile, packaged]), .data(ordersCSV, .open),
            ])
        #expect(FileDrop.actions(for: [text], in: session).isEmpty)
        #expect(!FileDrop.drop([text], on: session))
        cleanup()
    }

    @Test func `a data file fills a waiting source, opens a blank workbook, or is added`()
        async throws
    {
        defer { cleanup() }
        let waiting = try WorkbookSession(contentsOf: workbookFile)
        #expect(
            FileDrop.actions(for: [ordersCSV], in: waiting) == [.data(ordersCSV, .attach("orders"))]
        )

        let blank = WorkbookSession()
        #expect(FileDrop.actions(for: [ordersCSV], in: blank) == [.data(ordersCSV, .open)])

        let document = try await documentWithData()
        let returns = try copy(ordersCSV, as: "returns.csv")
        #expect(
            FileDrop.actions(for: [returns], in: document.session) == [.data(returns, .add)])
        document.close()
    }

    // MARK: Data files

    @Test func `a data file dropped on a workbook with data adds a data source and a sheet`()
        async throws
    {
        defer { cleanup() }
        let document = try await documentWithData()
        let session = document.session
        let returns = try copy(ordersCSV, as: "Returns 2024.csv")

        #expect(FileDrop.drop([returns], on: session, display: false))
        try await waitUntil { session.dataGeneration(of: "returns_2024") != nil }

        #expect(session.workbook.dataSources.map(\.id) == ["orders", "returns_2024"])
        let added = try #require(findDataSource(session.workbook, "returns_2024"))
        #expect(added.name.string == "Returns 2024")
        #expect(!added.fields.isEmpty, "the fields come from the file")
        #expect(session.activeSheet?.dataSourceId == "returns_2024")
        #expect(session.workbook.sheets.count == 2)
        #expect(document.undoManager?.undoActionName == "Add Returns 2024.csv")

        // One undo step takes it all back
        document.undoManager?.undo()
        #expect(session.workbook.dataSources.map(\.id) == ["orders"])
        #expect(session.workbook.sheets.count == 1)
        document.close()
    }

    @Test func `the same file dropped twice gets an id of its own`() async throws {
        defer { cleanup() }
        let document = try await documentWithData()
        try await document.session.addDataFile(ordersCSV)
        #expect(document.session.workbook.dataSources.map(\.id) == ["orders", "orders1"])
        #expect(document.session.dataGeneration(of: "orders1") != nil)
        document.close()
    }

    @Test func `a file DuckDB can't read leaves the workbook and its history as they were`()
        async throws
    {
        defer { cleanup() }
        let document = try await documentWithData()
        let session = document.session
        let undoManager = try #require(document.undoManager)
        // Something to redo, which the failed drop must not wipe out
        session.drop(.field("region"), on: .shelf(.rows), slot: nil)
        undoManager.undo()
        #expect(undoManager.canRedo)
        let before = session.workbook
        let undoName = undoManager.undoActionName
        let redoName = undoManager.redoActionName
        let broken = folder.appending(path: "broken.parquet")
        try Data("not parquet".utf8).write(to: broken)

        await #expect(throws: (any Error).self) {
            try await session.addDataFile(broken)
        }
        #expect(session.workbook == before)
        #expect(undoManager.undoActionName == undoName)
        #expect(undoManager.redoActionName == redoName)
        #expect(undoManager.canRedo)
        undoManager.redo()
        #expect(session.workbook.sheets[0].rows.count == 1, "the redo is the one from before")
        document.close()
    }

    @Test func `a data file on a waiting workbook fills in its source`() async throws {
        defer { cleanup() }
        let session = try WorkbookSession(contentsOf: workbookFile)
        #expect(FileDrop.drop([ordersCSV], on: session, display: false))
        try await waitUntil { session.dataGeneration(of: "orders") != nil }
        #expect(session.workbook.dataSources.map(\.id) == ["orders"])
        await session.close()
    }

    // MARK: Workbooks

    @Test func `a workbook dropped on a window opens as its own document, once`() async throws {
        defer { cleanup() }
        let controller = DocumentController()
        let session = WorkbookSession()
        let dmwx = try copy(packaged, as: "Sales.dmwx")
        let dmw = try copy(workbookFile, as: "Sales.dmw")

        #expect(FileDrop.drop([dmwx, dmw], on: session, controller: controller, display: false))
        let opened = controller.documents.compactMap { $0 as? WorkbookDocument }
        #expect(opened.count == 2)
        let package = try #require(opened.first { $0.fileURL == dmwx })
        #expect(package is PackagedWorkbookDocument)
        #expect(package.fileType == UTType.packagedWorkbook.identifier)
        #expect(package.windowControllers.isEmpty, "display: false shows nothing")
        let text = try #require(opened.first { $0.fileURL == dmw })
        #expect(text.fileType == UTType.workbook.identifier)
        #expect(session.workbook.dataSources.isEmpty, "the window's own workbook is untouched")

        // Dropped again: the open document is found, not opened twice
        FileDrop.drop([dmwx], on: session, controller: controller, display: false)
        #expect(controller.documents.count == 2)

        await package.settled()
        #expect(package.session.dataGeneration(of: "orders") != nil, "its Parquet is read")
        for document in controller.documents { document.close() }
    }

    /// The Dock icon takes what `Info.plist` declares: both workbook types and the data files
    @Test func `the Dock icon accepts workbooks and data files`() throws {
        let data = try Data(contentsOf: Fixtures.url("mac/App/Info.plist"))
        let plist = try #require(
            try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        let types = try #require(plist["CFBundleDocumentTypes"] as? [[String: Any]])
        let accepted = Set(types.flatMap { $0["LSItemContentTypes"] as? [String] ?? [] })
        #expect(
            accepted.isSuperset(of: [
                UTType.workbook.identifier, UTType.packagedWorkbook.identifier,
                "public.comma-separated-values-text",
            ]))
    }

    /// A data file dropped on the Dock icon: AppKit hands it to the document controller's
    /// `openDocument`, the call made here, and it starts a new workbook on the file
    @Test func `a data file dropped on the Dock icon starts a new workbook`() async throws {
        let document = try await openThroughController(ordersCSV)
        #expect(document.fileURL == nil, "the CSV is never the document")
        #expect(document.session.workbook.dataSources.map(\.id) == ["orders"])
        document.close()
        cleanup()
    }

    /// The app's controller, as AppKit calls it for a file dropped on the Dock. A workbook takes
    /// the same call into `NSDocumentController`, which only opens types the running bundle
    /// declares, so in a test process it can only be checked statically (above); the drop on a
    /// window opens workbooks without that limit.
    func openThroughController(_ url: URL) async throws -> WorkbookDocument {
        let controller = DocumentController()
        return try await withCheckedThrowingContinuation { done in
            controller.openDocument(withContentsOf: url, display: false) { document, _, error in
                if let document = document as? WorkbookDocument {
                    done.resume(returning: document)
                } else {
                    done.resume(throwing: error ?? WorkbookDocumentError.unreadable("none"))
                }
            }
        }
    }
}
