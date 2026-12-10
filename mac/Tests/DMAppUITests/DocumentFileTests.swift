import AppKit
import DMCore
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

/// Documents on disk (#94), with no window controller: `NSDocument` is made, read, saved and
/// reverted by calling it, the way the window and AppKit's menu actions do.
@MainActor @Suite(.serialized) struct DocumentFileTests {
    let folder: URL
    let bookmarks: DataBookmarkStore
    var ordersCSV: URL { Fixtures.url("fixtures/orders.csv") }

    init() throws {
        folder = FileManager.default.temporaryDirectory.appending(
            path: "dm-doc-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        bookmarks = DataBookmarkStore(file: folder.appending(path: "bookmarks.json"))
    }

    func cleanup() { try? FileManager.default.removeItem(at: folder) }

    func makeDocument<D: WorkbookDocument>(_ type: D.Type = D.self) -> D {
        let document = D()
        document.bookmarks = bookmarks
        return document
    }

    /// A new workbook on orders.csv with Region on Rows and Sales on Columns
    func newDocument<D: WorkbookDocument>(_ type: D.Type = D.self) async throws -> D {
        let document = makeDocument(type)
        try await document.session.openDataFile(ordersCSV)
        let view = document.session.view(for: "sheet1")
        document.session.drop(.field("region"), on: .shelf(.rows), slot: nil)
        document.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        #expect(await view.settled() == .ready)
        return document
    }

    func save(
        _ document: WorkbookDocument, to url: URL, type: UTType,
        as operation: NSDocument.SaveOperationType = .saveAsOperation
    )
        async throws
    {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            document.save(to: url, ofType: type.identifier, for: operation) { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
        // AppKit finishes registering the file presenter on the run loop
        try await Task.sleep(for: .milliseconds(200))
    }

    func open<D: WorkbookDocument>(
        _ url: URL, as type: UTType, _ kind: D.Type = D.self, bookmarks: DataBookmarkStore? = nil
    ) async throws -> D {
        let document = makeDocument(kind)
        if let bookmarks { document.bookmarks = bookmarks }
        try document.read(from: url, ofType: type.identifier)
        document.fileURL = url
        document.fileType = type.identifier
        await document.settled()
        return document
    }

    func marks(_ document: WorkbookDocument) async -> [String: Double] {
        let view = document.session.view(for: "sheet1")
        _ = await view.settled()
        var out: [String: Double] = [:]
        for mark in view.drawnMarks() {
            if case .string(let region)? = mark.key.first,
                case .number(let value)? = mark.values["SUM(Sales)"]
            {
                out[region.string] = value
            }
        }
        return out
    }

    // MARK: .dmw

    @Test func `a .dmw is saved, reopened and equal, with its data file found beside it`()
        async throws
    {
        defer { cleanup() }
        let document = try await newDocument(WorkbookDocument.self)
        let expected = await marks(document)
        #expect(expected.count == 4)

        // Next to its data, as a workbook a user keeps beside the CSV
        try FileManager.default.copyItem(at: ordersCSV, to: folder.appending(path: "orders.csv"))
        let url = folder.appending(path: "Sales.dmw")
        try await save(document, to: url, type: .workbook)
        #expect(try Data(contentsOf: url) == saveWorkbookData(document.session.workbook))
        #expect(document.fileURL == url)

        let reopened = try await open(url, as: .workbook, WorkbookDocument.self)
        #expect(reopened.session.workbook == document.session.workbook)
        #expect(await marks(reopened) == expected)
        #expect(reopened.missingDataFiles.isEmpty)
        // The bookmark of the file it was opened with lives in the app's container, not the file
        let text = String(decoding: try Data(contentsOf: url), as: UTF8.self)
        #expect(!text.contains(folder.path))
        #expect(bookmarks.resolve("orders", in: url) != nil)
    }

    @Test func `a missing data file shows Locate and the workbook still opens`() async throws {
        defer { cleanup() }
        let document = try await newDocument(WorkbookDocument.self)
        let url = folder.appending(path: "Alone.dmw")
        try await save(document, to: url, type: .workbook)

        // A Mac that never opened the data file has no bookmark for it
        let empty = DataBookmarkStore(file: folder.appending(path: "none.json"))
        let reopened = try await open(url, as: .workbook, WorkbookDocument.self, bookmarks: empty)
        #expect(reopened.session.workbook == document.session.workbook)
        #expect(reopened.missingDataFiles == ["orders": "orders.csv"])
        let view = reopened.session.view(for: "sheet1")
        guard case .failed(let message) = await view.settled() else {
            Issue.record("expected the sheet to wait for its data")
            return
        }
        #expect(message.contains("orders.csv"))

        try await reopened.locateData(for: "orders", at: ordersCSV)
        #expect(reopened.missingDataFiles.isEmpty)
        #expect(await marks(reopened).count == 4)
        // and the next open finds it by the bookmark, with no sibling file around
        let again = try await open(url, as: .workbook, WorkbookDocument.self)
        #expect(again.missingDataFiles.isEmpty)
        #expect(await marks(again).count == 4)
    }

    @Test func `autosave in place, then revert to the saved version`() async throws {
        defer { cleanup() }
        let document = try await newDocument(WorkbookDocument.self)
        let url = folder.appending(path: "Revert.dmw")
        try await save(document, to: url, type: .workbook)
        let saved = document.session.workbook

        // An edit, autosaved in place
        document.session.setMarkType(
            .line, layerId: try #require(document.session.activeSheet?.layers.first?.id))
        try await save(document, to: url, type: .workbook, as: .autosaveInPlaceOperation)
        #expect(openWorkbook(data: try Data(contentsOf: url)).workbook == document.session.workbook)
        #expect(document.session.workbook != saved)

        // Revert to the version before: the file goes back and the session follows
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            let original = saveWorkbookData(saved)
            do { try original.write(to: url) } catch {
                done.resume(throwing: error)
                return
            }
            do {
                try document.revert(toContentsOf: url, ofType: UTType.workbook.identifier)
                done.resume()
            } catch { done.resume(throwing: error) }
        }
        #expect(document.session.workbook == saved)
        #expect(document.undoManager?.canUndo == false)
    }

    @Test func `Duplicate, Rename and Move To keep the workbook`() async throws {
        defer { cleanup() }
        let document = try await newDocument(WorkbookDocument.self)
        let url = folder.appending(path: "Original.dmw")
        try await save(document, to: url, type: .workbook)

        // Duplicate writes a copy straight to a temporary file and reads it into a new document;
        // the shared controller of a test process doesn't know the app's types, so do both here
        let copyURL = folder.appending(path: "Copy.dmw")
        try document.write(
            to: copyURL, ofType: UTType.workbook.identifier, for: .saveToOperation,
            originalContentsURL: nil)
        let copy = makeDocument(WorkbookDocument.self)
        try copy.read(from: copyURL, ofType: UTType.workbook.identifier)
        #expect(copy.session.workbook == document.session.workbook)

        let renamed = folder.appending(path: "Renamed.dmw")
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            document.move(to: renamed) { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
        #expect(document.fileURL?.lastPathComponent == "Renamed.dmw")
        #expect(FileManager.default.fileExists(atPath: renamed.path))
        #expect(!FileManager.default.fileExists(atPath: url.path))
    }

    // MARK: .dmwx

    @Test func `a packaged workbook is saved with its data and opens with no data file`()
        async throws
    {
        defer { cleanup() }
        let document = try await newDocument(PackagedWorkbookDocument.self)
        let expected = await marks(document)
        let url = folder.appending(path: "Sales.dmwx")
        try await save(document, to: url, type: .packagedWorkbook)

        let contents = try #require(unpackWorkbook(contentsOf: url, limits: .web).contents)
        #expect(contents.workbook.dataSources.count == 1)
        #expect(embeddedSources(contents.workbook).count == 1)
        #expect(contents.data["orders"]?.prefix(4) == Data("PAR1".utf8))
        let archive = try ZipArchive(try Data(contentsOf: url))
        #expect(
            archive.entries.map(\.name).sorted() == [
                "data/orders.parquet", "manifest.json", "workbook.json",
            ])

        let reopened = try await open(url, as: .packagedWorkbook, PackagedWorkbookDocument.self)
        #expect(reopened.session.workbook == contents.workbook)
        #expect(await marks(reopened) == expected)
        #expect(reopened.missingDataFiles.isEmpty)
    }

    @Test
    func `an autosave of a package with the same data clones the file and writes only a tail`()
        async throws
    {
        defer { cleanup() }
        let document = try await newDocument(PackagedWorkbookDocument.self)
        let url = folder.appending(path: "Auto.dmwx")
        try await save(document, to: url, type: .packagedWorkbook)
        #expect(document.lastReport.withLock { $0 }?.mode == .fresh)

        let reopened = try await open(url, as: .packagedWorkbook, PackagedWorkbookDocument.self)
        let before = try ZipArchive(try Data(contentsOf: url))
        let dataBefore = try #require(before.entry(named: "data/orders.parquet"))

        // A spec edit, autosaved in place: the Parquet is not read, exported or copied
        reopened.session.setMarkType(
            .line, layerId: try #require(reopened.session.activeSheet?.layers.first?.id))
        try await save(reopened, to: url, type: .packagedWorkbook, as: .autosaveInPlaceOperation)
        let report = try #require(reopened.lastReport.withLock { $0 })
        #expect(report.mode == .clonedTail)
        #expect(report.bytesWritten < report.fileSize / 2 || report.fileSize < 100_000)

        let after = try ZipArchive(try Data(contentsOf: url))
        let dataAfter = try #require(after.entry(named: "data/orders.parquet"))
        #expect(dataAfter == dataBefore, "the data entry is where it was, byte for byte")
        let result = try #require(unpackWorkbook(contentsOf: url, limits: .web).contents)
        #expect(result.workbook == reopened.session.workbook)
        #expect(
            result.stamps == [
                "orders": DataStamp(
                    crc32: dataBefore.crc32, byteLength: Int(dataBefore.uncompressedSize))
            ])
        #expect(result.data["orders"] != nil)
    }

    @Test func `a data source that was loaded again is exported on the next save`() async throws {
        defer { cleanup() }
        let document = try await newDocument(PackagedWorkbookDocument.self)
        let url = folder.appending(path: "Reload.dmwx")
        try await save(document, to: url, type: .packagedWorkbook)
        let reopened = try await open(url, as: .packagedWorkbook, PackagedWorkbookDocument.self)

        // The user loads the file again: the table is new, so its Parquet is re-exported
        try await reopened.session.attachData(ordersCSV, to: "orders")
        try await save(reopened, to: url, type: .packagedWorkbook, as: .saveOperation)
        #expect(reopened.lastReport.withLock { $0 }?.mode == .fresh)
        let result = try #require(unpackWorkbook(contentsOf: url, limits: .web).contents)
        #expect(result.data["orders"] != nil)
    }

    @Test func `the packages the web saved open as documents`() async throws {
        defer { cleanup() }
        let url = Fixtures.url("fixtures/compat/web/dashboard-1.dmwx")
        let document = try await open(url, as: .packagedWorkbook, PackagedWorkbookDocument.self)
        #expect(document.session.workbook.sheets.count == 2)
        let sheet = try #require(document.session.workbook.sheets.first)
        let view = document.session.view(for: sheet.id)
        let phase = await view.settled()
        // The data is in DuckDB. The sheets use filters, which the compiler doesn't support yet
        // (#93), so they may still say so: what they must never say is that the data is missing.
        #expect(document.session.dataGeneration(of: "orders") != nil)
        if case .failed(let message) = phase { #expect(!message.contains("Open orders")) }
        #expect(document.missingDataFiles.isEmpty)
        document.close()
    }

    @Test func `a package over 512 MB warns that the web viewer refuses it`() {
        let report = PackageWriteReport(
            mode: .fresh, fileSize: 600 * 1_048_576, bytesWritten: 0, stamps: [:])
        #expect(report.exceedsWebViewerLimit)
        #expect(
            !PackageWriteReport(
                mode: .fresh, fileSize: 512 * 1_048_576, bytesWritten: 0, stamps: [:]
            ).exceedsWebViewerLimit)
    }

    // MARK: Data files open as new workbooks

    @Test func `CSV, Parquet and JSON files each open a new workbook`() async throws {
        defer { cleanup() }
        let source = try await newDocument(PackagedWorkbookDocument.self)
        let packaged = folder.appending(path: "p.dmwx")
        try await save(source, to: packaged, type: .packagedWorkbook)
        let parquetURL = folder.appending(path: "orders.parquet")
        try #require(unpackWorkbook(contentsOf: packaged, limits: .web).contents?.data["orders"])
            .write(to: parquetURL)
        let jsonURL = folder.appending(path: "rows.json")
        try Data(#"[{"region":"West","sales":1},{"region":"East","sales":2}]"#.utf8).write(
            to: jsonURL)

        for file in [ordersCSV, parquetURL, jsonURL] {
            let document: WorkbookDocument = try await withCheckedThrowingContinuation { done in
                NSDocumentController.shared.openDataFile(file, display: false) {
                    document, _, error in
                    if let document = document as? WorkbookDocument, error == nil {
                        done.resume(returning: document)
                    } else {
                        done.resume(
                            throwing: error ?? WorkbookDocumentError.unreadable("no document"))
                    }
                }
            }
            #expect(document.session.workbook.dataSources.count == 1, "\(file.lastPathComponent)")
            #expect(document.session.workbook.sheets.count == 1)
            #expect(document.fileURL == nil)
            document.close()
        }
    }

    @Test func `a bomb or a damaged package is refused by the document with a message`() throws {
        defer { cleanup() }
        let url = folder.appending(path: "bad.dmwx")
        try Data("PK not really".utf8).write(to: url)
        let document = makeDocument(PackagedWorkbookDocument.self)
        #expect(throws: WorkbookDocumentError.self) {
            try document.read(from: url, ofType: UTType.packagedWorkbook.identifier)
        }
    }

    // MARK: The files the web suite opens

    /// `fixtures/compat/mac`: what this app writes for a workbook on orders.csv. The web suite
    /// (`pnpm test`) opens, validates and queries both. Set `DM_WRITE_COMPAT=1` to write them again.
    @Test func `the Mac-written compat files are what the document writes`() async throws {
        defer { cleanup() }
        let document = try await newDocument(PackagedWorkbookDocument.self)
        let dmw = folder.appending(path: "mac-sales-by-region.dmw")
        let dmwx = folder.appending(path: "mac-sales-by-region.dmwx")
        try await save(document, to: dmw, type: .workbook)
        try await save(document, to: dmwx, type: .packagedWorkbook)

        let target = Fixtures.url("fixtures/compat/mac")
        if ProcessInfo.processInfo.environment["DM_WRITE_COMPAT"] != nil {
            for file in [dmw, dmwx] {
                let destination = target.appending(path: file.lastPathComponent)
                try? FileManager.default.removeItem(at: destination)
                try FileManager.default.copyItem(at: file, to: destination)
            }
        }

        // The .dmw is canonical text: the same bytes every time
        #expect(
            try Data(contentsOf: target.appending(path: dmw.lastPathComponent))
                == (try Data(contentsOf: dmw)))
        // The .dmwx holds the same workbook, with the data embedded, and its Parquet opens
        let committed = try #require(
            unpackWorkbook(contentsOf: target.appending(path: dmwx.lastPathComponent), limits: .web)
                .contents)
        let fresh = try #require(unpackWorkbook(contentsOf: dmwx, limits: .web).contents)
        #expect(committed.workbook == fresh.workbook)
        #expect(committed.workbook == withEmbeddedData(document.session.workbook))
        #expect(committed.data["orders"]?.prefix(4) == Data("PAR1".utf8))
    }

    @Test func `a data file name from the workbook can't point out of its folder`() throws {
        defer { cleanup() }
        let inside = folder.appending(path: "book").standardizedFileURL.resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: inside, withIntermediateDirectories: true)
        try Data("a,b\n1,2\n".utf8).write(to: folder.appending(path: "secret.csv"))
        try Data("a,b\n1,2\n".utf8).write(to: inside.appending(path: "ok.csv"))
        try FileManager.default.createSymbolicLink(
            at: inside.appending(path: "link.csv"),
            withDestinationURL: folder.appending(path: "secret.csv"))

        #expect(
            WorkbookDocument.siblingURL(named: "ok.csv", in: inside)?.lastPathComponent == "ok.csv")
        for name in ["../secret.csv", "/etc/hosts", "a/b.csv", "..", ".", "", "link.csv"] {
            #expect(WorkbookDocument.siblingURL(named: name, in: inside) == nil, "\(name)")
        }
    }
}
