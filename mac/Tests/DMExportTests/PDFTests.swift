import CoreGraphics
import DMRender
import Foundation
import PDFKit
import Testing

@testable import DMExport

/// A PDF page's size in points
func mediaSize(_ document: PDFDocument, _ page: Int) throws -> CGSize {
    try #require(document.page(at: page)).bounds(for: .mediaBox).size
}

@Suite struct PDFTests {
    // The cases of src/export/pdf.test.ts: the layout is pure, so it is tested on its own
    @Test func `turns A4 to landscape for a wide chart and fits it inside the margins`() throws {
        let scene = try fixtureScene("bar", size: Size(width: 800, height: 400))
        let layout = pageLayout(for: scene, hasTitle: false)
        #expect(layout.landscape)
        #expect(layout.width == 841.89 && layout.height == 595.28)
        let chart = layout.chart
        #expect(abs(chart.width / chart.height - 2) < 1e-9)
        #expect(chart.x >= 36)
        #expect(chart.x + chart.width <= 841.89 - 36 + 1e-9)
        #expect(chart.y + chart.height <= 595.28 - 36 + 1e-9)
        // Centred across
        #expect(abs((chart.x - 36) - (841.89 - 36 - (chart.x + chart.width))) < 1e-9)
    }

    @Test func `takes letter, a fixed orientation, a margin and room for a title`() throws {
        let scene = try fixtureScene("bar", size: Size(width: 800, height: 400))
        let layout = pageLayout(
            for: scene, hasTitle: true,
            options: PDFOptions(pageSize: .letter, orientation: .portrait, margin: 50))
        #expect(layout.width == 612 && layout.height == 792)
        #expect(abs(layout.chart.width - (612 - 100)) < 1e-9)
        #expect(layout.title == Point(x: 50, y: 50))
        #expect(layout.chart.y == 50 + 24)
    }

    @Test func `fit is a page the size of the chart, at 0.75 pt per px`() throws {
        let scene = try fixtureScene("bar", size: Size(width: 800, height: 400))
        let layout = pageLayout(for: scene, hasTitle: false, options: PDFOptions(pageSize: .fit))
        #expect(layout.width == 600 && layout.height == 300)
        #expect(layout.chart == Rect(x: 0, y: 0, width: 600, height: 300))
    }

    @Test func `refuses an empty page list`() {
        #expect(throws: ExportError.noPages) { try pdfData([]) }
    }

    // MARK: The document

    @Test(arguments: [
        (PDFOptions.PageSize.a4, PDFOptions.Orientation.portrait, 595.28, 841.89),
        (.a4, .landscape, 841.89, 595.28),
        (.letter, .portrait, 612, 792),
        (.letter, .landscape, 792, 612),
    ])
    func `A4 or Letter, portrait or landscape`(
        size: PDFOptions.PageSize, orientation: PDFOptions.Orientation, width: Double,
        height: Double
    ) throws {
        let data = try pdfData(
            try lightScene("bar"), options: PDFOptions(pageSize: size, orientation: orientation))
        let document = try #require(PDFDocument(data: data))
        #expect(document.pageCount == 1)
        let page = try mediaSize(document, 0)
        #expect(abs(page.width - width) < 0.01 && abs(page.height - height) < 0.01)
    }

    @Test func `one view or several pages`() throws {
        let ids = ["bar", "line", "circle"]
        let pages = try ids.map { PDFPage(scene: try lightScene($0), title: "Sheet \($0)") }
        let document = try #require(PDFDocument(data: try pdfData(pages)))
        #expect(document.pageCount == 3)
        let text = document.string ?? ""
        for id in ids { #expect(text.contains("Sheet \(id)")) }
    }

    @Test func `each page takes the shape of its own chart`() throws {
        let wide = try lightScene("bar", size: Size(width: 800, height: 400))
        let tall = try lightScene("bar", size: Size(width: 400, height: 800))
        let document = try #require(
            PDFDocument(data: try pdfData([PDFPage(scene: wide), PDFPage(scene: tall)])))
        #expect(try mediaSize(document, 0).width > mediaSize(document, 0).height)
        #expect(try mediaSize(document, 1).width < mediaSize(document, 1).height)
    }

    @Test func `the chart's text is real, selectable text`() throws {
        let scene = try lightScene("bar")
        let document = try #require(PDFDocument(data: try pdfData(scene)))
        let text = document.string ?? ""
        let drawn = (scene.under + scene.over).compactMap { shape -> String? in
            if case .text(let t) = shape { t.text } else { nil }
        }
        #expect(!drawn.isEmpty)
        for label in drawn.prefix(8) {
            #expect(text.contains(label), "\(label) is not in the PDF's text")
        }
        // It can be found, which an outlined glyph never is
        let found = document.findString(drawn[0], withOptions: [])
        #expect(!found.isEmpty)
    }

    @Test func `shapes are vectors: a chart of marks holds no image`() throws {
        let data = try pdfData(try lightScene("circle"))
        #expect(!containsImage(data))
    }

    @Test func `a dense mark layer is an image, and the text is still text`() throws {
        let scene = try lightScene("circle")
        let data = try pdfData(scene, options: PDFOptions(denseThreshold: 5))
        #expect(containsImage(data))
        let document = try #require(PDFDocument(data: data))
        let text = document.string ?? ""
        let drawn = scene.over.compactMap { shape -> String? in
            if case .text(let t) = shape { t.text } else { nil }
        }
        #expect(!drawn.isEmpty)
        for label in drawn.prefix(8) { #expect(text.contains(label)) }
    }

    @Test func `a title goes in the document's properties`() throws {
        let data = try pdfData(try lightScene("bar"), options: PDFOptions(title: "Sales by region"))
        let document = try #require(PDFDocument(data: data))
        #expect(
            document.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String
                == "Sales by region")
    }

    @Test func `a selection is kept: the other marks are dimmed`() throws {
        let scene = try lightScene("bar")
        let key = scene.key(of: scene.markRefs[0])
        let plain = try pdfData(scene)
        let picked = try pdfData(scene, interaction: InteractionState(selection: [key]))
        #expect(plain != picked)
        // Hover is never exported
        let hovered = try pdfData(scene, interaction: InteractionState(hover: key))
        #expect(PDFDocument(data: hovered)?.pageCount == 1)
    }
}

/// An image XObject in the file: the mark layer of a dense page
func containsImage(_ data: Data) -> Bool {
    data.range(of: Data("/Subtype /Image".utf8)) != nil
}
