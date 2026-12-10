import CoreGraphics
import DMCore
import DMRender
import DMSpec
import Foundation

// SVG export: a serializer over the same scene the Core Graphics backend draws, written as the
// web's `toSVG` + `svgFileText` write it (src/render/svg.ts, src/export/svg.ts): the same
// elements in the same order, colours as literal values on every element, the font stacks on
// every text element, and clip paths in a <defs>. Text stays text.
//
// Above the dense threshold the mark layer (background, gridlines, lines, areas, marks) is one
// <image>, and axes, headers and labels are still vectors on top of it.

public struct SVGOptions: Sendable {
    /// Selection and highlight to keep (dimmed marks stay dimmed), and the marks Hide took away.
    /// Hover is never exported.
    public var interaction: InteractionState?
    /// Written as the SVG's <title>, which viewers show as its name
    public var title: String?
    /// More marks than this and the mark layer is an image
    public var denseThreshold: Int

    public init(
        interaction: InteractionState? = nil, title: String? = nil,
        denseThreshold: Int = denseMarkThreshold
    ) {
        self.interaction = interaction
        self.title = title
        self.denseThreshold = denseThreshold
    }
}

/// The standalone SVG document as text
public func svgFileText(_ scene: Scene, options: SVGOptions = .init()) throws -> String {
    var writer = SVGWriter(scene: scene, state: exportedState(options.interaction))
    let dense = scene.markCount > options.denseThreshold
    let body = try writer.body(dense: dense)
    var head = ""
    if let title = options.title { head += "<title>\(escapeXML(title))</title>" }
    let defs = writer.clips.isEmpty ? "" : "<defs>\(writer.clips.joined())</defs>"
    let svg =
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"\(n(scene.width))\" height=\"\(n(scene.height))\" viewBox=\"0 0 \(n(scene.width)) \(n(scene.height))\" version=\"1.1\">"
        + head + defs + body + "</svg>"
    return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\(svg)\n"
}

public func svgData(_ scene: Scene, options: SVGOptions = .init()) throws -> Data {
    Data(try svgFileText(scene, options: options).utf8)
}

// MARK: Writer

/// Rounded to two places and written the way JavaScript writes a number, as the web's `n`
func n(_ value: Double) -> String {
    jsString((value * 100 + 0.5).rounded(.down) / 100)
}

func escapeXML(_ text: String) -> String {
    var out = ""
    out.reserveCapacity(text.utf8.count)
    for scalar in text.unicodeScalars {
        switch scalar {
        case "&": out += "&amp;"
        case "<": out += "&lt;"
        case ">": out += "&gt;"
        case "\"": out += "&quot;"
        case "'": out += "&apos;"
        // Control characters are not allowed in XML 1.0 at all
        case "\u{0}"..<"\u{9}", "\u{B}", "\u{C}", "\u{E}"..<"\u{20}": continue
        default: out.unicodeScalars.append(scalar)
        }
    }
    return out
}

private struct SVGWriter {
    let scene: Scene
    let alpha: [[Float]]?
    let state: InteractionState?
    var clips: [String] = []
    private var colors: [String: String] = [:]

    init(scene: Scene, state: InteractionState?) {
        self.scene = scene
        self.state = state
        self.alpha = markAlpha(scene, state)
    }

    mutating func clipID(_ r: Rect) -> String {
        let id = "c\(clips.count)"
        clips.append(
            "<clipPath id=\"\(id)\"><rect x=\"\(n(r.x))\" y=\"\(n(r.y))\" width=\"\(n(r.width))\" height=\"\(n(r.height))\"/></clipPath>"
        )
        return id
    }

    /// A colour as a literal SVG value: hex when opaque, rgba() otherwise. Modern CSS syntax
    /// such as `rgb(0 0 0 / 0.09)` is not understood by every SVG reader, so it is rewritten.
    mutating func color(_ css: String) -> String {
        if let hit = colors[css] { return hit }
        let made: String
        if let parsed = CSSColor(css) {
            let c = parsed.components
            func byte(_ v: Double) -> Int { Int((v * 255).rounded()) }
            if c.a >= 1 {
                made = "#" + [c.r, c.g, c.b].map { hex(byte($0)) }.joined()
            } else {
                made = "rgba(\(byte(c.r)),\(byte(c.g)),\(byte(c.b)),\(n(c.a)))"
            }
        } else {
            made = escapeXML(css)
        }
        colors[css] = made
        return made
    }

    private func hex(_ value: Int) -> String {
        let text = String(max(0, min(255, value)), radix: 16)
        return text.count == 1 ? "0" + text : text
    }

    mutating func body(dense: Bool) throws -> String {
        var out: [String] = []
        if dense {
            out.append(try denseImage())
        } else {
            out.append(
                "<rect width=\"\(n(scene.width))\" height=\"\(n(scene.height))\" fill=\"\(color(scene.background))\"/>"
            )
            for shape in scene.under { out.append(element(shape)) }
            out.append(contentsOf: seriesElements())
            out.append(contentsOf: markElements())
        }
        for shape in scene.over { out.append(element(shape)) }
        return out.joined()
    }

    mutating func denseImage() throws -> String {
        let image = try denseLayerImage(scene, interaction: state)
        let png = try encodePNG(image).base64EncodedString()
        return
            "<image x=\"0\" y=\"0\" width=\"\(n(scene.width))\" height=\"\(n(scene.height))\" preserveAspectRatio=\"none\" href=\"data:image/png;base64,\(png)\"/>"
    }

    // MARK: Series and marks

    mutating func seriesElements() -> [String] {
        var out: [String] = []
        var best = [Int: Float]()
        if let alpha {
            for (b, batch) in scene.marks.enumerated() {
                guard let s = batch.series else { continue }
                for a in alpha[b] { best[s] = max(best[s] ?? 0, a) }
            }
        }
        for (index, series) in scene.series.enumerated() {
            var a: Float = 1
            if alpha != nil, !series.marks.isEmpty { a = best[index] ?? 1 }
            // Every point of it hidden: the line goes with them
            if a == 0 { continue }
            let opacity = a < 1 ? " opacity=\"\(n(Double(a)))\"" : ""
            let id = clipID(series.clip)
            let inner = series.shapes.map { element($0) }.joined()
            out.append("<g clip-path=\"url(#\(id))\"\(opacity)>\(inner)</g>")
        }
        return out
    }

    mutating func markElements() -> [String] {
        // Panes that clip get their own group, the rest share one
        var byPane: [Int: [String]] = [:]
        var order: [Int] = []
        for (b, batch) in scene.marks.enumerated() where batch.kind != .point && batch.count > 0 {
            let pane = scene.panes[batch.pane].clip ? batch.pane : -1
            if byPane[pane] == nil { order.append(pane) }
            for i in 0..<batch.count {
                let a = alpha?[b][i] ?? 1
                if a == 0 { continue }
                let el = markElement(batch, i)
                byPane[pane, default: []].append(
                    a < 1 ? "<g opacity=\"\(n(Double(a)))\">\(el)</g>" : el)
            }
        }
        var out: [String] = []
        for pane in order {
            let list = (byPane[pane] ?? []).joined()
            if pane >= 0 {
                out.append("<g clip-path=\"url(#\(clipID(scene.panes[pane].rect)))\">\(list)</g>")
            } else {
                out.append("<g>\(list)</g>")
            }
        }
        return out
    }

    mutating func markElement(_ batch: MarkBatch, _ i: Int) -> String {
        let fill = scene.palette[Int(batch.color[i])]
        let outline = batch.outline
        switch batch.kind {
        case .rect:
            return element(
                .rect(
                    RectShape(
                        rect: Rect(
                            x: Double(batch.px[i]), y: Double(batch.py[i]),
                            width: Double(batch.pw[i]), height: Double(batch.ph[i])),
                        radii: batch.radii.isEmpty ? nil : batch.radii[i], fill: fill,
                        stroke: outline, strokeWidth: outline == nil ? nil : batch.outlineWidth)))
        case .circle:
            let b = batch.bounds(at: i)
            return element(
                .circle(
                    CircleShape(
                        cx: b.x + b.width / 2, cy: b.y + b.height / 2, r: b.width / 2, fill: fill,
                        stroke: outline, strokeWidth: outline == nil ? nil : batch.outlineWidth)))
        case .symbol:
            let b = batch.bounds(at: i)
            let name = batch.symbol[i]
            // The cross-like times glyph is two strokes: it has no inside to fill
            let isTimes = name == .times
            return element(
                .symbol(
                    SymbolShape(
                        symbol: name, cx: b.x + b.width / 2, cy: b.y + b.height / 2,
                        size: Double(batch.size[i]), fill: isTimes ? nil : fill,
                        stroke: isTimes ? fill : outline,
                        strokeWidth: isTimes ? 2 : (outline == nil ? nil : batch.outlineWidth))))
        case .text:
            return element(
                .text(
                    TextShape(
                        x: Double(batch.px[i]), y: Double(batch.py[i]), text: batch.text[i],
                        font: batch.font ?? FontSpec(size: 12), fill: batch.ink ?? "#000000",
                        align: batch.align[i], baseline: .middle)))
        case .point:
            return ""
        }
    }

    // MARK: Shapes

    mutating func element(_ shape: Shape) -> String {
        switch shape {
        case .line(let l):
            return
                "<line x1=\"\(n(l.x1))\" y1=\"\(n(l.y1))\" x2=\"\(n(l.x2))\" y2=\"\(n(l.y2))\" stroke=\"\(color(l.stroke))\" stroke-width=\"\(n(l.strokeWidth))\"/>"
        case .rect(let r):
            return rectElement(r)
        case .circle(let c):
            return
                "<circle cx=\"\(n(c.cx))\" cy=\"\(n(c.cy))\" r=\"\(n(c.r))\"\(paint(c.fill, c.stroke, c.strokeWidth, c.opacity))/>"
        case .path(let p):
            guard let first = p.points.first else { return "" }
            var d = "M\(n(first.x)),\(n(first.y))"
            for point in p.points.dropFirst() { d += "L\(n(point.x)),\(n(point.y))" }
            if p.closed { d += "Z" }
            return
                "<path d=\"\(d)\"\(paint(p.fill, p.stroke, p.strokeWidth, p.opacity)) stroke-linejoin=\"round\" stroke-linecap=\"round\"/>"
        case .symbol(let s):
            return
                "<path d=\"\(symbolData(s.symbol, size: s.size))\" transform=\"translate(\(n(s.cx)),\(n(s.cy)))\"\(paint(s.fill, s.stroke, s.strokeWidth, s.opacity)) stroke-linecap=\"round\"/>"
        case .text(let t):
            let family = t.font.family == .mono ? scene.style.monoFont : scene.style.sansFont
            var rotation = ""
            if let degrees = t.rotate, degrees != 0 {
                rotation = " transform=\"rotate(\(n(degrees)) \(n(t.x)) \(n(t.y)))\""
            }
            let anchor = ["left": "start", "center": "middle", "right": "end"][t.align.rawValue]!
            let baseline = [
                "top": "hanging", "middle": "central", "bottom": "text-after-edge",
                "alphabetic": "alphabetic",
            ][t.baseline.rawValue]!
            return
                "<text x=\"\(n(t.x))\" y=\"\(n(t.y))\" fill=\"\(color(t.fill))\" font-family=\"\(escapeXML(family))\" font-size=\"\(jsString(t.font.size))\" font-weight=\"\(t.font.weight)\" text-anchor=\"\(anchor)\" dominant-baseline=\"\(baseline)\"\(rotation)>\(escapeXML(t.text))</text>"
        }
    }

    private mutating func paint(
        _ fill: String?, _ stroke: String?, _ width: Double?, _ opacity: Double?
    ) -> String {
        var out = " fill=\"\(fill.map { color($0) } ?? "none")\""
        if let stroke { out += " stroke=\"\(color(stroke))\" stroke-width=\"\(n(width ?? 1))\"" }
        if let opacity, opacity != 1 { out += " opacity=\"\(n(opacity))\"" }
        return out
    }

    private mutating func rectElement(_ r: RectShape) -> String {
        let radii = r.radii ?? .zero
        let attrs = paint(r.fill, r.stroke, r.strokeWidth, r.opacity)
        let box = r.rect
        let head =
            "x=\"\(n(box.x))\" y=\"\(n(box.y))\" width=\"\(n(box.width))\" height=\"\(n(box.height))\""
        let all = [radii.topLeft, radii.topRight, radii.bottomRight, radii.bottomLeft]
        if all.allSatisfy({ $0 == 0 }) { return "<rect \(head)\(attrs)/>" }
        if all.allSatisfy({ $0 == all[0] }) {
            return "<rect \(head) rx=\"\(n(all[0]))\"\(attrs)/>"
        }
        // Different corners (a bar rounded on its data end only): a path
        let (tl, tr, br, bl) = (radii.topLeft, radii.topRight, radii.bottomRight, radii.bottomLeft)
        let (x, y, w, h) = (box.x, box.y, box.width, box.height)
        var d = "M\(n(x + tl)),\(n(y))H\(n(x + w - tr))"
        if tr != 0 { d += "A\(n(tr)),\(n(tr)) 0 0 1 \(n(x + w)),\(n(y + tr))" }
        d += "V\(n(y + h - br))"
        if br != 0 { d += "A\(n(br)),\(n(br)) 0 0 1 \(n(x + w - br)),\(n(y + h))" }
        d += "H\(n(x + bl))"
        if bl != 0 { d += "A\(n(bl)),\(n(bl)) 0 0 1 \(n(x)),\(n(y + h - bl))" }
        d += "V\(n(y + tl))"
        if tl != 0 { d += "A\(n(tl)),\(n(tl)) 0 0 1 \(n(x + tl)),\(n(y))" }
        d += "Z"
        return "<path d=\"\(d)\"\(attrs)/>"
    }
}

/// The glyph's path data. A circle is written as the two arcs d3-shape writes (and every SVG
/// reader draws exactly), the rest as the outline Core Graphics draws.
private func symbolData(_ name: SymbolName, size: Double) -> String {
    guard name == .circle else { return pathData(symbolPath(name, size: size)) }
    let r = (size / Double.pi).squareRoot()
    func three(_ v: Double) -> String { jsString((v * 1000).rounded() / 1000) }
    let (a, minus) = (three(r), three(-r))
    return "M\(a),0A\(a),\(a),0,1,1,\(minus),0A\(a),\(a),0,1,1,\(a),0"
}

/// A Core Graphics path as SVG path data
private func pathData(_ path: CGPath) -> String {
    var d = ""
    path.applyWithBlock { pointer in
        let element = pointer.pointee
        let p = element.points
        switch element.type {
        case .moveToPoint: d += "M\(n(p[0].x)),\(n(p[0].y))"
        case .addLineToPoint: d += "L\(n(p[0].x)),\(n(p[0].y))"
        case .addQuadCurveToPoint:
            d += "Q\(n(p[0].x)),\(n(p[0].y)) \(n(p[1].x)),\(n(p[1].y))"
        case .addCurveToPoint:
            d +=
                "C\(n(p[0].x)),\(n(p[0].y)) \(n(p[1].x)),\(n(p[1].y)) \(n(p[2].x)),\(n(p[2].y))"
        case .closeSubpath: d += "Z"
        @unknown default: break
        }
    }
    return d
}

// MARK: Dimming

/// Opacity per batch and mark: 0 for a mark Hide took away and, when something is selected or
/// highlighted, the dim opacity for everything else. Nil when every mark draws as it is.
func markAlpha(_ scene: Scene, _ state: InteractionState?) -> [[Float]]? {
    guard let state else { return nil }
    var picked = Set<String>()
    for key in state.selection { picked.insert(keyID(key)) }
    for key in state.highlight { picked.insert(keyID(key)) }
    let hidden = Set(state.hidden.map(keyID))
    if picked.isEmpty && hidden.isEmpty { return nil }
    let dim = picked.isEmpty ? Float(1) : Float(scene.style.dimOpacity)
    return scene.marks.map { batch in
        batch.key.map { key in
            let id = keyID(key)
            if hidden.contains(id) { return 0 }
            return picked.isEmpty || picked.contains(id) ? 1 : dim
        }
    }
}
