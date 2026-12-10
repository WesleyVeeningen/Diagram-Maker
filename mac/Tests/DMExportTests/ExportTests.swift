import AppKit
import DMRender
import DMSpec
import Foundation
import PDFKit
import Testing

@testable import DMExport

@Suite struct ExportTests {
    func content(_ id: String = "bar") throws -> ExportContent {
        let item = try #require(renderCases().first { $0.id == id })
        let scene = try lightScene(id)
        return ExportContent(scene: scene, table: table(item.rows), title: "Sales")
    }

    @Test func `the format comes from the file name`() {
        #expect(ExportFormat(fileName: "chart.PNG") == .png)
        #expect(ExportFormat(fileName: "a.b.svg") == .svg)
        #expect(ExportFormat(fileName: "chart.pdf") == .pdf)
        #expect(ExportFormat(fileName: "data.csv") == .csv)
        #expect(ExportFormat(fileName: "chart") == nil)
        #expect(ExportFormat(fileName: "chart.gif") == nil)
    }

    @Test(arguments: ExportFormat.allCases)
    func `every format writes a file of its kind`(format: ExportFormat) throws {
        let folder = try scratchFolder()
        let url = folder.appending(path: "chart.\(format.fileExtension)")
        try exportFile(format, try content(), to: url)
        let data = try Data(contentsOf: url)
        switch format {
        case .png: #expect(Array(data.prefix(4)) == [0x89, 0x50, 0x4E, 0x47])
        case .pdf:
            #expect(Array(data.prefix(5)) == Array("%PDF-".utf8))
            #expect(PDFDocument(data: data)?.pageCount == 1)
        case .svg: #expect(String(decoding: data, as: UTF8.self).contains("<svg "))
        case .csv: #expect(String(decoding: data, as: UTF8.self).hasSuffix("\r\n"))
        }
    }

    @Test func `the SVG and PDF carry the sheet's name`() throws {
        let svg = String(decoding: try exportData(.svg, try content()), as: UTF8.self)
        #expect(svg.contains("<title>Sales</title>"))
        let pdf = try #require(PDFDocument(data: try exportData(.pdf, try content())))
        #expect(pdf.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String == "Sales")
    }

    @Test func `nothing to draw is a message, not a crash`() {
        let empty = ExportContent(scene: nil)
        for format in ExportFormat.allCases {
            #expect(throws: ExportFailure.nothingToExport(format)) { try exportData(format, empty) }
        }
        #expect(ExportFailure.nothingToExport(.csv).description.contains("data"))
    }

    // MARK: CSV: visible only

    @Test func `visible only leaves out the rows the chart does not draw`() throws {
        let item = try #require(renderCases().first { $0.id == "bar" })
        let scene = try lightScene("bar")
        let everything = table(item.rows)
        let drawn = visibleRows(of: scene)
        #expect(!drawn.isEmpty)
        #expect(drawn == drawn.sorted() && Set(drawn).count == drawn.count)
        #expect(drawn.allSatisfy { $0 >= 0 && $0 < everything.rowCount })

        var settings = ExportSettings()
        settings.visibleOnly = true
        let content = ExportContent(scene: scene, table: everything)
        let lines = String(decoding: try exportData(.csv, content, settings), as: UTF8.self)
            .split(separator: "\r\n", omittingEmptySubsequences: true)
        #expect(lines.count == drawn.count + 1)
        let all = String(decoding: try exportData(.csv, content), as: UTF8.self)
            .split(separator: "\r\n", omittingEmptySubsequences: true)
        #expect(all.count == everything.rowCount + 1)
    }

    @Test func `a mark Hide took away is not visible`() throws {
        let scene = try lightScene("bar")
        let first = scene.markRefs[0]
        let row = Int(scene.marks[first.batch].row[first.index])
        #expect(visibleRows(of: scene).contains(row))
        #expect(!visibleRows(of: scene, hidden: [scene.key(of: first)]).contains(row))
    }

    // MARK: Dragging out

    @Test func `the dragged chart is a PDF and a PNG, made when asked`() throws {
        let scene = try lightScene("bar")
        let item = ChartPasteboardItem(scene: scene)
        #expect(item.writableTypes(for: .general) == [.pdf, .png])
        let pdf = try #require(item.pasteboardPropertyList(forType: .pdf) as? Data)
        #expect(PDFDocument(data: pdf)?.pageCount == 1)
        let png = try #require(item.pasteboardPropertyList(forType: .png) as? Data)
        #expect(Array(png.prefix(4)) == [0x89, 0x50, 0x4E, 0x47])
        #expect(item.pasteboardPropertyList(forType: .string) == nil)
    }

    // MARK: Dense layers

    @Test func `thirty thousand marks: a small PDF with an image, and the labels as text`()
        throws
    {
        let item = try #require(
            [perfCase(30_000)].first)
        let scene = buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding,
            options: BuildOptions(
                theme: .light, size: Size(width: 800, height: 500), measureText: coreTextMeasure))
        #expect(scene.markCount > denseMarkThreshold)
        let data = try pdfData(scene)
        #expect(containsImage(data))
        // A vector disc each would be megabytes
        #expect(data.count < 2_000_000)
        let document = try #require(PDFDocument(data: data))
        let labels = scene.over.compactMap { shape -> String? in
            if case .text(let t) = shape { t.text } else { nil }
        }
        #expect(!labels.isEmpty)
        #expect(labels.prefix(5).allSatisfy { document.string?.contains($0) == true })

        let svg = try svgFileText(scene)
        #expect(svg.contains("<image "))
        #expect(!svg.contains("<circle"))
        #expect(svg.utf8.count < 3_000_000)
    }
}
