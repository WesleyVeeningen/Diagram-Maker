import CoreGraphics
import CoreText
import DMCore
import DMRender
import DMSpec
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A finished preview: the first dashboard or sheet as drawn by the real pipeline, or the summary
/// card. A value, so it leaves the main actor and Quick Look draws it on any thread.
public struct WorkbookPreview: Sendable {
    public enum Content: Hashable, Sendable {
        case dashboard(Id)
        case sheet(Id)
        /// The card, and why the view wasn't drawn
        case summary(WorkbookSummary, PreviewFallback)
    }

    public var content: Content
    /// In points, y down
    public var size: CGSize
    /// From opening the file to the finished tiles
    public var elapsed: Duration
    /// How much the process grew while the preview loaded and drew
    public var memoryGrowth: Int

    let tiles: [Tile]

    /// Why the card was drawn, or nil when the view was
    public var fallback: PreviewFallback? {
        if case .summary(_, let reason) = content { return reason }
        return nil
    }

    /// Draws the preview in `context`, whose user space is the preview's: origin top left, y down,
    /// in points
    public func draw(in context: CGContext) {
        context.saveGState()
        defer { context.restoreGState() }
        context.setFillColor(Palette.background)
        context.fill(CGRect(origin: .zero, size: size))
        for tile in tiles {
            context.saveGState()
            switch tile.kind {
            case .scene(let scene):
                context.clip(to: tile.rect)
                context.translateBy(x: tile.rect.minX, y: tile.rect.minY)
                drawScene(scene, in: context)
            case .text(let text, let style):
                drawText(text, style, in: tile.rect, context: context)
            case .rule:
                context.setFillColor(Palette.hairline)
                context.fill(tile.rect)
            }
            context.restoreGState()
        }
    }

    /// One page of PDF, the size of the preview: what the Quick Look preview extension returns
    public func pdfData() -> Data {
        let data = NSMutableData()
        var box = CGRect(origin: .zero, size: size)
        guard let consumer = CGDataConsumer(data: data as CFMutableData),
            let context = CGContext(consumer: consumer, mediaBox: &box, nil)
        else { return Data() }
        context.beginPDFPage(nil)
        // PDF space is y up: flip it once so every tile draws as it does in a bitmap
        context.translateBy(x: 0, y: size.height)
        context.scaleBy(x: 1, y: -1)
        draw(in: context)
        context.endPDFPage()
        context.closePDF()
        return data as Data
    }

    /// A bitmap of the whole preview, `scale` pixels per point
    public func image(scale: Double = 2) -> CGImage? {
        image(fitting: size, scale: scale)
    }

    /// A bitmap that fits in `box` (points) with the preview's aspect ratio: the thumbnail
    public func image(fitting box: CGSize, scale: Double) -> CGImage? {
        guard size.width > 0, size.height > 0, box.width > 0, box.height > 0 else { return nil }
        let fit = min(box.width / size.width, box.height / size.height)
        let width = max(1, Int((size.width * fit * scale).rounded()))
        let height = max(1, Int((size.height * fit * scale).rounded()))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.setShouldSmoothFonts(false)
        context.interpolationQuality = .high
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: fit * scale, y: -fit * scale)
        draw(in: context)
        return context.makeImage()
    }

    /// PNG bytes of `image(scale:)`
    public func pngData(scale: Double = 2) -> Data? {
        guard let image = image(scale: scale) else { return nil }
        let data = NSMutableData()
        guard
            let destination = CGImageDestinationCreateWithData(
                data as CFMutableData, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}

/// One placed piece of a preview
struct Tile: Sendable {
    enum Kind: Sendable {
        case scene(DMRender.Scene)
        case text(String, TextStyle)
        case rule
    }

    var rect: CGRect
    var kind: Kind
}

/// Type for the card and the dashboard titles: the system font, as design.md asks
struct TextStyle: Hashable, Sendable {
    enum Tone: Hashable, Sendable { case primary, secondary, label }

    var size: CGFloat
    var emphasized = false
    var tone: Tone = .primary
    /// Points between letters: tighter on large text, a little looser on small caps
    var tracking: CGFloat = 0

    static let title = TextStyle(size: 22, emphasized: true, tracking: -0.4)
    static let body = TextStyle(size: 13)
    static let strong = TextStyle(size: 13, emphasized: true)
    static let note = TextStyle(size: 12, tone: .secondary)
    static let section = TextStyle(size: 10, emphasized: true, tone: .label, tracking: 0.6)
    static let tileTitle = TextStyle(size: 12, emphasized: true)

    /// Line height, for laying text out
    var leading: CGFloat { (size * 1.35).rounded() }
}

/// The card's few colors: near black on white, hairlines instead of boxes (design.md)
enum Palette {
    static let background = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    static let primary = CGColor(srgbRed: 0.11, green: 0.11, blue: 0.12, alpha: 1)
    static let secondary = CGColor(srgbRed: 0.43, green: 0.43, blue: 0.45, alpha: 1)
    static let label = CGColor(srgbRed: 0.56, green: 0.56, blue: 0.58, alpha: 1)
    static let hairline = CGColor(srgbRed: 0.9, green: 0.9, blue: 0.92, alpha: 1)

    static func color(_ tone: TextStyle.Tone) -> CGColor {
        switch tone {
        case .primary: primary
        case .secondary: secondary
        case .label: label
        }
    }
}

/// One line of text at the top left of `rect`, cut with an ellipsis when it doesn't fit
private func drawText(_ text: String, _ style: TextStyle, in rect: CGRect, context: CGContext) {
    let line = textLine(text, style, width: rect.width)
    let font = textFont(style)
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    context.textPosition = CGPoint(x: rect.minX, y: rect.minY + CTFontGetAscent(font))
    CTLineDraw(line, context)
}

func textFont(_ style: TextStyle) -> CTFont {
    CTFontCreateUIFontForLanguage(style.emphasized ? .emphasizedSystem : .system, style.size, nil)
        ?? CTFontCreateWithName("Helvetica" as CFString, style.size, nil)
}

private func textLine(_ text: String, _ style: TextStyle, width: CGFloat) -> CTLine {
    func line(_ string: String) -> CTLine {
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): textFont(style),
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): Palette.color(
                style.tone),
            NSAttributedString.Key(kCTKernAttributeName as String): style.tracking,
        ]
        return CTLineCreateWithAttributedString(
            NSAttributedString(string: string, attributes: attributes))
    }
    let full = line(text)
    guard CTLineGetTypographicBounds(full, nil, nil, nil) > width,
        let cut = CTLineCreateTruncatedLine(full, width, .end, line("…"))
    else { return full }
    return cut
}

/// How wide a line of text is
func textWidth(_ text: String, _ style: TextStyle) -> CGFloat {
    CGFloat(CTLineGetTypographicBounds(textLine(text, style, width: .infinity), nil, nil, nil))
}
