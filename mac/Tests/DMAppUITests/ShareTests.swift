import AppKit
import DMCore
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

/// The toolbar's Share button (#105). The share picker is the system's and needs a window, so
/// the tests take what it would be given and load each item the way a share service does.
@MainActor @Suite(.serialized) struct ShareTests {
    var ordersCSV: URL { Fixtures.url("fixtures/orders.csv") }

    /// A workbook on orders.csv with Region on Rows and Sales on Columns, drawn
    func drawnDocument() async throws -> WorkbookDocument {
        let document = WorkbookDocument()
        try await document.session.openDataFile(ordersCSV)
        let view = document.session.view(for: "sheet1")
        document.session.drop(.field("region"), on: .shelf(.rows), slot: nil)
        document.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        #expect(await view.settled() == .ready)
        return document
    }

    /// Loads a file the way a share service does, and keeps a copy (the provider's file is only
    /// there during the callback)
    func loadFile(_ provider: NSItemProvider, _ type: UTType) async throws -> URL {
        let keep = FileManager.default.temporaryDirectory.appending(
            path: "dm-share-\(UUID().uuidString).\(type.preferredFilenameExtension ?? "bin")")
        return try await withCheckedThrowingContinuation { done in
            _ = provider.loadFileRepresentation(for: type) { url, _, error in
                guard let url else {
                    done.resume(throwing: error ?? CocoaError(.fileReadUnknown))
                    return
                }
                do {
                    try FileManager.default.copyItem(at: url, to: keep)
                    done.resume(returning: keep)
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }

    func loadData(_ provider: NSItemProvider, _ type: UTType) async throws -> Data {
        try await withCheckedThrowingContinuation { done in
            _ = provider.loadDataRepresentation(for: type) { data, error in
                if let data {
                    done.resume(returning: data)
                } else {
                    done.resume(throwing: error ?? CocoaError(.fileReadUnknown))
                }
            }
        }
    }

    @Test func `the picker offers the packaged workbook and the image exports of the sheet`()
        async throws
    {
        let document = try await drawnDocument()
        let items = Share.items(for: document)
        #expect(items.count == 3)
        #expect(items[0].hasItemConformingToTypeIdentifier(UTType.packagedWorkbook.identifier))
        #expect(items[0].suggestedName?.hasSuffix(".dmwx") == true)
        #expect(items[1].hasItemConformingToTypeIdentifier(UTType.png.identifier))
        #expect(items[1].suggestedName?.hasSuffix(" - Sheet 1.png") == true)
        #expect(items[2].hasItemConformingToTypeIdentifier(UTType.pdf.identifier))
        #expect(items[2].suggestedName?.hasSuffix(" - Sheet 1.pdf") == true)
        document.close()
    }

    @Test func `the shared package opens with the workbook and its data`() async throws {
        let document = try await drawnDocument()
        let url = try await loadFile(Share.items(for: document)[0], .packagedWorkbook)
        defer { try? FileManager.default.removeItem(at: url) }

        let contents = try #require(unpackWorkbook(contentsOf: url).contents)
        #expect(contents.workbook.sheets == document.session.workbook.sheets)
        #expect(embeddedSources(contents.workbook).map(\.id) == ["orders"])
        #expect((contents.data["orders"]?.count ?? 0) > 0)
        // A copy: the document keeps no file and nothing new to save
        #expect(document.fileURL == nil)
        document.close()
    }

    /// Sharing writes a copy beside the document and never through it, so the document's own
    /// file and what it knows about its data stay right: the next save still works
    @Test func `sharing a package with new data leaves the next save working`() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(
            path: "dm-share-save-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let document = try await drawnDocument()
        let url = folder.appending(path: "Report v1.2.dmwx")
        try await save(document, to: url, as: .saveAsOperation)

        let returns = folder.appending(path: "returns.csv")
        try FileManager.default.copyItem(at: ordersCSV, to: returns)
        try await document.session.addDataFile(returns)
        #expect(Share.items(for: document)[0].suggestedName == "Report v1.2.dmwx")
        let shared = try await loadFile(Share.items(for: document)[0], .packagedWorkbook)
        defer { try? FileManager.default.removeItem(at: shared) }
        let sharedContents = try #require(unpackWorkbook(contentsOf: shared).contents)
        #expect(sharedContents.data.keys.map(\.string).sorted() == ["orders", "returns"])

        try await save(document, to: url, as: .saveOperation)
        let saved = try #require(unpackWorkbook(contentsOf: url).contents)
        #expect(saved.data.keys.map(\.string).sorted() == ["orders", "returns"])
        document.close()
    }

    func save(_ document: WorkbookDocument, to url: URL, as operation: NSDocument.SaveOperationType)
        async throws
    {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            document.save(to: url, ofType: UTType.packagedWorkbook.identifier, for: operation) {
                error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
    }

    @Test func `the shared image is a PNG of the sheet on screen`() async throws {
        let document = try await drawnDocument()
        let png = try await loadData(Share.items(for: document)[1], .png)
        #expect(png.starts(with: [0x89, 0x50, 0x4E, 0x47]))
        let image = try #require(
            CGImageSourceCreateWithData(png as CFData, nil).flatMap {
                CGImageSourceCreateImageAtIndex($0, 0, nil)
            })
        let viewport = document.session.view(for: "sheet1").viewport
        #expect(image.width == Int(viewport.width * 2))
        document.close()
    }

    @Test func `the shared PDF is the export of the sheet`() async throws {
        let document = try await drawnDocument()
        let pdf = try await loadData(Share.items(for: document)[2], .pdf)
        #expect(pdf.starts(with: Data("%PDF".utf8)))
        document.close()
    }

    @Test func `a blank workbook offers the package only`() {
        let document = WorkbookDocument()
        #expect(Share.items(for: document).count == 1)
        document.close()
    }

    @Test func `the toolbar item asks for the window's document each time it opens`() async throws {
        let document = try await drawnDocument()
        var current: WorkbookDocument? = nil
        let item = ShareToolbarItem { current }
        #expect(item.itemIdentifier == .share)
        #expect(item.delegate === item)
        #expect(item.items(for: item).isEmpty)
        current = document
        #expect(item.items(for: item).count == 3)
        document.close()
    }
}
