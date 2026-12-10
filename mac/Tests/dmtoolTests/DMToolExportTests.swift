import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import Testing

@testable import dmtool

/// `dmtool export` writes every format with no window, from a data file and the fields named on
/// the command line. Files go to a temp folder.
@Suite struct DMToolExportTests {
    let folder: URL

    init() throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "dmtool-export-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// The web's CSV for the same sheet (`src/export/csv.ts`), written by the web's own tests
    /// run on fixtures/orders.csv: Tests/DMExportTests/Golden
    static func golden(_ name: String) throws -> String {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<2 { url.deleteLastPathComponent() }
        let file = url.appending(path: "DMExportTests/Golden/\(name)")
        return String(decoding: try Data(contentsOf: file), as: UTF8.self)
    }

    func export(
        _ format: String, rows: [String] = ["region"], columns: [String] = ["sales"],
        _ extra: [String] = []
    ) async throws -> URL {
        let out = folder.appending(path: "out-\(UUID()).\(format)")
        var arguments = ["export", ordersURL.path, "--out", out.path]
        for field in rows { arguments += ["--rows", field] }
        for field in columns { arguments += ["--columns", field] }
        var log: [String] = []
        let status = await DMTool.run(arguments + extra) { log.append($0) }
        #expect(status == 0, "\(log)")
        #expect(log.last?.hasPrefix("wrote") == true)
        return out
    }

    @Test(arguments: [
        ("region-sales", ["region"], ["sales"]),
        ("product-sales-profit", ["product"], ["sales", "profit"]),
        ("product-sales", ["product"], ["sales"]),
    ])
    func `csv equals the web's csv byte for byte`(
        name: String, rows: [String], columns: [String]
    ) async throws {
        // The web's golden is the exact values; the file escapes text, so compare the file with
        // the escaped golden, and the plain golden with --no-escape
        let escaped = try await export("csv", rows: rows, columns: columns)
        #expect(
            String(decoding: try Data(contentsOf: escaped), as: UTF8.self)
                == (try Self.golden("\(name).escaped.csv")))
        let plain = try await export("csv", rows: rows, columns: columns, ["--no-escape"])
        #expect(
            String(decoding: try Data(contentsOf: plain), as: UTF8.self)
                == (try Self.golden("\(name).csv")))
    }

    @Test func `png at 1x, 2x and 3x`() async throws {
        for scale in [1, 2, 3] {
            let png = try await export(
                "png", ["--width", "640", "--height", "400", "--scale", "\(scale)"])
            let source = try #require(CGImageSourceCreateWithURL(png as CFURL, nil))
            let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
            #expect(image.width == 640 * scale)
            #expect(image.height == 400 * scale)
        }
    }

    @Test func `pdf has the chart's text as text`() async throws {
        let pdf = try await export("pdf", ["--page", "letter"])
        let document = try #require(PDFDocument(url: pdf))
        #expect(document.pageCount == 1)
        let text = document.string ?? ""
        for word in ["East", "North", "South", "West"] { #expect(text.contains(word)) }
        let page = try #require(document.page(at: 0))
        // Letter, turned to the wide chart
        #expect(page.bounds(for: .mediaBox).size == CGSize(width: 792, height: 612))
    }

    @Test func `svg is a standalone document`() async throws {
        let svg = try await export("svg")
        let text = String(decoding: try Data(contentsOf: svg), as: UTF8.self)
        #expect(text.hasPrefix("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg "))
        #expect(text.contains(">West</text>"))
    }

    @Test func `the format comes from the extension, and an unknown one asks for --format`()
        async throws
    {
        var log: [String] = []
        let status = await DMTool.run(
            ["export", ordersURL.path, "--rows", "region", "--columns", "sales", "--out", "x.bin"]
        ) { log.append($0) }
        #expect(status == 1)
        #expect(log.last?.contains("--format") == true)
    }

    @Test func `export options parse`() throws {
        let options = try DMTool.parseRender(
            [
                "orders.csv", "-o", "o.pdf", "--format", "PDF", "--page", "fit", "--orientation",
                "landscape", "--visible-only", "--bom", "--no-escape",
            ], exporting: true)
        #expect(options.format == .pdf)
        #expect(options.page == .fit)
        #expect(options.orientation == .landscape)
        #expect(options.visibleOnly && options.bom && !options.escapeFormulas)
        #expect(throws: DMTool.Failure.self) {
            try DMTool.parseRender(["a.csv", "-o", "x", "--format", "gif"], exporting: true)
        }
        // The export flags mean nothing to render
        #expect(throws: DMTool.Failure.self) {
            try DMTool.parseRender(["a.csv", "-o", "x.png", "--bom"])
        }
    }
}
