import CoreGraphics
import CoreText
import DMRender
import Foundation

// PDF export: the Core Graphics backend drawing the scene into a PDF context, so every shape is
// a vector and every label is text a reader can select and search (CTLineDraw into a PDF context
// embeds the font and writes real text). One scene per page, scaled to fit inside the margins.
// A port of src/export/pdf.ts's layout, with its A4 and Letter sizes and `fit`.
//
// Above the dense threshold the mark layer is placed as an image, and axes, headers and labels
// are still vectors on top (docs/mac/architecture.md §7.4).

public struct PDFPage {
    public var scene: Scene
    /// Printed above the chart
    public var title: String?
    /// The selection and Hide to keep; hover never is
    public var interaction: InteractionState?

    public init(scene: Scene, title: String? = nil, interaction: InteractionState? = nil) {
        self.scene = scene
        self.title = title
        self.interaction = interaction
    }
}

public struct PDFOptions: Sendable {
    public enum PageSize: String, Sendable, CaseIterable {
        case a4, letter
        /// Each page is the size of its chart
        case fit
    }
    public enum Orientation: String, Sendable, CaseIterable {
        case portrait, landscape
        /// Turns the page to match the chart's shape
        case auto
    }

    public var pageSize: PageSize
    public var orientation: Orientation
    /// In points (1/72 inch). Defaults to 36 (half an inch), 0 for `fit`.
    public var margin: Double?
    /// The document title in the PDF's properties
    public var title: String?
    /// More marks than this and a page places its mark layer as an image
    public var denseThreshold: Int

    public init(
        pageSize: PageSize = .a4, orientation: Orientation = .auto, margin: Double? = nil,
        title: String? = nil, denseThreshold: Int = denseMarkThreshold
    ) {
        self.pageSize = pageSize
        self.orientation = orientation
        self.margin = margin
        self.title = title
        self.denseThreshold = denseThreshold
    }
}

/// Points per scene unit: 72 pt per inch over 96 px per inch, as on the web
public let pointsPerPixel = 0.75

/// Where a page puts its chart, in points, y down from the top left
public struct PDFPageLayout: Equatable, Sendable {
    public var width: Double
    public var height: Double
    public var landscape: Bool
    public var chart: Rect
    public var title: Point?
}

private let paperSizes: [PDFOptions.PageSize: (short: Double, long: Double)] = [
    .a4: (595.28, 841.89), .letter: (612, 792),
]
private let titleSize = 14.0
private let titleGap = 10.0

/// Where a page puts its chart. Pure, so it is tested on its own.
public func pageLayout(
    for scene: Scene, hasTitle: Bool, options: PDFOptions = .init()
) -> PDFPageLayout {
    let fit = options.pageSize == .fit
    let margin = options.margin ?? (fit ? 0 : 36)
    let titleSpace = hasTitle ? titleSize + titleGap : 0
    let natural = Size(
        width: scene.width * pointsPerPixel, height: scene.height * pointsPerPixel)

    if fit {
        let width = natural.width + margin * 2
        let height = natural.height + titleSpace + margin * 2
        return PDFPageLayout(
            width: width, height: height, landscape: width > height,
            chart: Rect(
                x: margin, y: margin + titleSpace, width: natural.width, height: natural.height),
            title: hasTitle ? Point(x: margin, y: margin) : nil)
    }

    // A paper size, turned to the chart unless told otherwise
    let landscape =
        switch options.orientation {
        case .auto: scene.width > scene.height
        case .landscape: true
        case .portrait: false
        }
    let paper = paperSizes[options.pageSize] ?? paperSizes[.a4]!
    let (width, height) = landscape ? (paper.long, paper.short) : (paper.short, paper.long)

    // Scale the chart to the space left, keeping its shape, centred
    let room = Size(width: width - margin * 2, height: height - margin * 2 - titleSpace)
    let scale = min(room.width / natural.width, room.height / natural.height)
    let chartWidth = natural.width * scale
    let chartHeight = natural.height * scale
    return PDFPageLayout(
        width: width, height: height, landscape: landscape,
        chart: Rect(
            x: margin + (room.width - chartWidth) / 2, y: margin + titleSpace, width: chartWidth,
            height: chartHeight),
        title: hasTitle ? Point(x: margin, y: margin) : nil)
}

/// The pages as a PDF document
public func pdfData(_ pages: [PDFPage], options: PDFOptions = .init()) throws -> Data {
    if pages.isEmpty { throw ExportError.noPages }
    let data = NSMutableData()
    var firstBox = CGRect(x: 0, y: 0, width: 1, height: 1)
    var info: [CFString: Any] = [kCGPDFContextCreator: "Diagram Maker"]
    if let title = options.title { info[kCGPDFContextTitle] = title }
    guard let consumer = CGDataConsumer(data: data),
        let context = CGContext(consumer: consumer, mediaBox: &firstBox, info as CFDictionary)
    else { throw ExportError.encoding("PDF") }

    for page in pages {
        let layout = pageLayout(for: page.scene, hasTitle: page.title != nil, options: options)
        var box = CGRect(x: 0, y: 0, width: layout.width, height: layout.height)
        let pageInfo =
            [kCGPDFContextMediaBox: Data(bytes: &box, count: MemoryLayout<CGRect>.size)]
            as CFDictionary
        context.beginPDFPage(pageInfo)
        // y down, in points
        context.translateBy(x: 0, y: CGFloat(layout.height))
        context.scaleBy(x: 1, y: -1)
        if let title = page.title, let at = layout.title {
            drawTitle(title, at: at, in: context)
        }
        try drawPage(page, layout: layout, in: context, denseThreshold: options.denseThreshold)
        context.endPDFPage()
    }
    context.closePDF()
    return data as Data
}

/// One scene as a PDF
public func pdfData(
    _ scene: Scene, interaction: InteractionState? = nil, options: PDFOptions = .init()
) throws -> Data {
    try pdfData([PDFPage(scene: scene, interaction: interaction)], options: options)
}

private func drawPage(
    _ page: PDFPage, layout: PDFPageLayout, in context: CGContext, denseThreshold: Int
) throws {
    let scene = page.scene
    let state = exportedState(page.interaction)
    let chart = layout.chart
    context.saveGState()
    context.clip(to: CGRect(x: chart.x, y: chart.y, width: chart.width, height: chart.height))
    context.translateBy(x: chart.x, y: chart.y)
    context.scaleBy(x: chart.width / scene.width, y: chart.height / scene.height)
    if scene.markCount > denseThreshold {
        let image = try denseLayerImage(scene, interaction: state)
        // The image is upright; this space is y down
        context.saveGState()
        context.translateBy(x: 0, y: CGFloat(scene.height))
        context.scaleBy(x: 1, y: -1)
        context.draw(image, in: CGRect(x: 0, y: 0, width: scene.width, height: scene.height))
        context.restoreGState()
        drawScene(scene, in: context, interaction: state, layers: .chrome)
    } else {
        drawScene(scene, in: context, interaction: state)
    }
    context.restoreGState()
}

private func drawTitle(_ title: String, at point: Point, in context: CGContext) {
    let font = CTFontCreateWithName("Helvetica" as CFString, titleSize, nil)
    let attributes: [CFString: Any] = [
        kCTFontAttributeName: font, kCTForegroundColorFromContextAttributeName: true,
    ]
    let line = CTLineCreateWithAttributedString(
        CFAttributedStringCreate(nil, title as CFString, attributes as CFDictionary))
    context.saveGState()
    context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
    // The baseline sits one ascent below the top of the title
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    context.textPosition = CGPoint(x: point.x, y: point.y + CTFontGetAscent(font))
    CTLineDraw(line, context)
    context.restoreGState()
}
