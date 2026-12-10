import CoreGraphics
import CoreText
import Foundation

// The Core Graphics backend: draws a `Scene` into any `CGContext` (docs/mac/architecture.md
// §7.3). Core Graphics and Core Text only, no AppKit, so it works into a bitmap with no window.
//
// The context's user space is the scene's: the origin at the top left and y growing downwards.
// `renderImage` sets that up for a bitmap; a view flips its own context first.
//
// Marks are filled one by one. A path per colour would be fewer calls and far slower: Core
// Graphics rasterises a path of thousands of subpaths at about 27 µs per mark, against about
// 1.5 µs when each mark is its own fill.

/// The parts of a scene a view keeps on separate layers, so a hover or a selection redraws one
/// layer and never the marks (docs/mac/architecture.md §7.3)
public struct SceneLayers: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }

    /// The background, gridlines, lines and areas, and the marks, undimmed. Hidden marks are
    /// left out: Hide is the one state that reaches this layer.
    public static let marks = SceneLayers(rawValue: 1 << 0)
    /// Axes, headers, labels and legends: transparent, drawn over the marks
    public static let chrome = SceneLayers(rawValue: 1 << 1)
    /// Transparent, over the chrome: the selection (a veil over the panes with the picked marks
    /// drawn again on top) and the hover outline
    public static let overlay = SceneLayers(rawValue: 1 << 2)
    /// One picture: the selection dims marks in place, as it always has
    public static let all: SceneLayers = [.marks, .chrome, .overlay]
}

/// Draws `scene` into `context`. With fewer than `.all` layers only those parts are drawn, and
/// the three layers stacked in order look the same as drawing them all at once.
public func drawScene(
    _ scene: Scene, in context: CGContext, interaction: InteractionState? = nil,
    layers: SceneLayers = .all
) {
    let drawer = SceneDrawer(scene: scene, context: context)
    if layers == .all {
        drawer.draw(interaction)
    } else {
        drawer.draw(layers, interaction)
    }
}

/// Renders `scene` into a new bitmap of `scale` pixels per point, headless: no window, no
/// AppKit. Text is drawn with grayscale smoothing so images match across machines.
public func renderImage(
    _ scene: Scene, scale: Double = 2, interaction: InteractionState? = nil
) -> CGImage? {
    let width = max(1, Int((scene.width * scale).rounded()))
    let height = max(1, Int((scene.height * scale).rounded()))
    guard
        let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.setShouldSmoothFonts(false)
    context.setAllowsFontSmoothing(false)
    context.interpolationQuality = .high
    // y down, in points
    context.translateBy(x: 0, y: CGFloat(height))
    context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
    drawScene(scene, in: context, interaction: interaction)
    return context.makeImage()
}

private final class SceneDrawer {
    let scene: Scene
    let ctx: CGContext
    private var colors: [String: CGColor] = [:]
    private var fonts: [FontSpec: CTFont] = [:]
    private var palette: [CGColor] = []

    init(scene: Scene, context: CGContext) {
        self.scene = scene
        self.ctx = context
        palette.reserveCapacity(scene.palette.count)
        for css in scene.palette { palette.append(color(css)) }
    }

    // MARK: Resources

    func color(_ css: String) -> CGColor {
        if let hit = colors[css] { return hit }
        let c = (CSSColor(css) ?? CSSColor(r: 255, g: 0, b: 255)).components
        let made = CGColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: c.a)
        colors[css] = made
        return made
    }

    func font(_ spec: FontSpec) -> CTFont {
        if let hit = fonts[spec] { return hit }
        let made = CoreTextFonts.font(
            size: spec.size, weight: spec.weight, mono: spec.family == .mono)
        fonts[spec] = made
        return made
    }

    // MARK: Scene

    func draw(_ state: InteractionState?) {
        let alpha = targetAlpha(state)
        ctx.saveGState()
        ctx.setFillColor(color(scene.background))
        ctx.fill(CGRect(x: 0, y: 0, width: scene.width, height: scene.height))
        for shape in scene.under { draw(shape) }
        drawSeries(alpha)
        drawMarks(alpha)
        for shape in scene.over { draw(shape) }
        ctx.restoreGState()
        drawHover(state)
    }

    /// Some of the layers, each with a transparent background except the marks
    func draw(_ layers: SceneLayers, _ state: InteractionState?) {
        if layers.contains(.marks) {
            ctx.saveGState()
            ctx.setFillColor(color(scene.background))
            ctx.fill(CGRect(x: 0, y: 0, width: scene.width, height: scene.height))
            for shape in scene.under { draw(shape) }
            let visible = targetAlpha(state, dims: false)
            drawSeries(visible)
            drawMarks(visible)
            ctx.restoreGState()
        }
        if layers.contains(.chrome) {
            ctx.saveGState()
            for shape in scene.over { draw(shape) }
            ctx.restoreGState()
        }
        if layers.contains(.overlay) {
            drawPicked(state)
            drawHover(state)
        }
    }

    /// The selection over an undimmed marks layer: the panes are veiled in the surface colour,
    /// which over the surface gives what drawing the other marks at `dimOpacity` gives, and the
    /// picked marks are drawn again on top
    private func drawPicked(_ state: InteractionState?) {
        guard let state, !(state.selection.isEmpty && state.highlight.isEmpty),
            let alpha = targetAlpha(state)
        else { return }
        ctx.saveGState()
        ctx.setFillColor(color(scene.style.surface))
        ctx.setAlpha(CGFloat(1 - scene.style.dimOpacity))
        for pane in scene.panes { ctx.fill(cgRect(pane.rect)) }
        ctx.restoreGState()

        // Picked only: everything else stays under the veil
        let picked = alpha.map { batch in batch.map { $0 >= 1 ? Float(1) : 0 } }
        var pickedSeries = Set<Int>()
        for (b, batch) in scene.marks.enumerated() {
            if let s = batch.series, picked[b].contains(1) { pickedSeries.insert(s) }
        }
        for (index, series) in scene.series.enumerated() where pickedSeries.contains(index) {
            ctx.saveGState()
            ctx.clip(to: cgRect(series.clip))
            for shape in series.shapes { draw(shape) }
            ctx.restoreGState()
        }
        ctx.saveGState()
        drawMarks(picked)
        ctx.restoreGState()
    }

    /// Opacity per batch-and-index: 0 for a hidden mark and, with `dims`, the dim opacity for
    /// what a selection or highlight did not pick. Nil when every mark draws as it is.
    private func targetAlpha(_ state: InteractionState?, dims: Bool = true) -> [[Float]]? {
        guard let state else { return nil }
        var picked = Set<String>()
        if dims {
            for k in state.selection { picked.insert(keyID(k)) }
            for k in state.highlight { picked.insert(keyID(k)) }
        }
        let hidden = Set(state.hidden.map(keyID))
        if picked.isEmpty && hidden.isEmpty { return nil }
        let dim: Float = picked.isEmpty ? 1 : Float(scene.style.dimOpacity)
        return scene.marks.map { batch in
            batch.key.map { key in
                let id = keyID(key)
                if hidden.contains(id) { return 0 }
                return picked.isEmpty || picked.contains(id) ? 1 : dim
            }
        }
    }

    // MARK: Lines and areas

    private func drawSeries(_ alpha: [[Float]]?) {
        var best = [Int: Float]()
        if let alpha {
            for (b, batch) in scene.marks.enumerated() {
                guard let s = batch.series else { continue }
                for a in alpha[b] { best[s] = max(best[s] ?? 0, a) }
            }
        }
        for (index, series) in scene.series.enumerated() {
            ctx.saveGState()
            ctx.clip(to: cgRect(series.clip))
            if alpha != nil, series.marks.isEmpty == false {
                let a = best[index] ?? 1
                // Every point of it hidden: the line goes with them
                if a == 0 {
                    ctx.restoreGState()
                    continue
                }
                ctx.setAlpha(CGFloat(a))
            }
            for shape in series.shapes { draw(shape) }
            ctx.restoreGState()
        }
    }

    // MARK: Marks

    private func drawMarks(_ alpha: [[Float]]?) {
        // Dimmed marks first, so the picked ones sit on top
        var order = Array(scene.marks.indices)
        if alpha != nil {
            order.sort { a, b in (alpha![a].min() ?? 1) < (alpha![b].min() ?? 1) }
        }
        for b in order {
            let batch = scene.marks[b]
            if batch.kind == .point || batch.count == 0 { continue }
            ctx.saveGState()
            if scene.panes[batch.pane].clip { ctx.clip(to: cgRect(scene.panes[batch.pane].rect)) }
            let marksAlpha = alpha?[b]
            switch batch.kind {
            case .rect: drawRects(batch, marksAlpha)
            case .circle: drawCircles(batch, marksAlpha)
            case .symbol: drawSymbols(batch, marksAlpha)
            case .text: drawTexts(batch, marksAlpha)
            case .point: break
            }
            ctx.restoreGState()
        }
    }

    /// A mark's outline is the surface colour: a gap between touching neighbours. Stroking it
    /// costs more than filling the mark, so a rectangle is filled inset by half the outline
    /// width instead. The mark ends where the outline would have started to cover it, and the
    /// gap shows the surface, as the stroke leaves it. Only the half of the stroke that falls
    /// outside the mark, which is surface on surface, is not painted.
    private func drawRects(_ batch: MarkBatch, _ alpha: [Float]?) {
        let inset = batch.outline == nil ? 0 : CGFloat(batch.outlineWidth) / 2
        let hasRadii = !batch.radii.isEmpty
        var current = -1
        for i in 0..<batch.count {
            if let alpha, alpha[i] == 0 { continue }
            let c = Int(batch.color[i])
            if c != current {
                ctx.setFillColor(palette[c])
                current = c
            }
            if let alpha { ctx.setAlpha(CGFloat(alpha[i])) }
            var rect = CGRect(
                x: CGFloat(batch.px[i]), y: CGFloat(batch.py[i]), width: CGFloat(batch.pw[i]),
                height: CGFloat(batch.ph[i]))
            if inset > 0 {
                if rect.width <= 2 * inset || rect.height <= 2 * inset { continue }
                rect = rect.insetBy(dx: inset, dy: inset)
            }
            // A corner that fits in under a pixel is a square corner: a bar 1 px wide gets no
            // arcs, and a chart of thousands of thin bars costs a plain fill each.
            if hasRadii, !batch.radii[i].isZero, min(rect.width, rect.height) >= 3 {
                var radii = batch.radii[i]
                if inset > 0 {
                    radii = CornerRadii(
                        topLeft: max(0, radii.topLeft - Double(inset)),
                        topRight: max(0, radii.topRight - Double(inset)),
                        bottomRight: max(0, radii.bottomRight - Double(inset)),
                        bottomLeft: max(0, radii.bottomLeft - Double(inset)))
                }
                addRoundedRect(rect, radii)
                ctx.fillPath()
            } else {
                ctx.fill(rect)
            }
        }
    }

    private func drawCircles(_ batch: MarkBatch, _ alpha: [Float]?) {
        let outline = batch.outline.map { color($0) }
        var current = -1
        for i in 0..<batch.count {
            if let alpha, alpha[i] == 0 { continue }
            let c = Int(batch.color[i])
            if c != current {
                ctx.setFillColor(palette[c])
                current = c
            }
            if let alpha { ctx.setAlpha(CGFloat(alpha[i])) }
            let rect = CGRect(
                x: CGFloat(batch.bx[i]), y: CGFloat(batch.by[i]), width: CGFloat(batch.bw[i]),
                height: CGFloat(batch.bh[i]))
            ctx.fillEllipse(in: rect)
            if let outline {
                ctx.setStrokeColor(outline)
                ctx.setLineWidth(CGFloat(batch.outlineWidth))
                ctx.strokeEllipse(in: rect)
            }
        }
    }

    private func drawSymbols(_ batch: MarkBatch, _ alpha: [Float]?) {
        let outline = batch.outline.map { color($0) }
        for i in 0..<batch.count {
            if let alpha, alpha[i] == 0 { continue }
            let paint = palette[Int(batch.color[i])]
            let cx = Double(batch.bx[i] + batch.bw[i] / 2)
            let cy = Double(batch.by[i] + batch.bh[i] / 2)
            if let alpha { ctx.setAlpha(CGFloat(alpha[i])) }
            let name = batch.symbol[i]
            addSymbol(name, cx: cx, cy: cy, size: Double(batch.size[i]))
            if name == .times {
                ctx.setStrokeColor(paint)
                ctx.setLineWidth(2)
                ctx.setLineCap(.round)
                ctx.strokePath()
            } else {
                ctx.setFillColor(paint)
                if let outline {
                    ctx.setStrokeColor(outline)
                    ctx.setLineWidth(CGFloat(batch.outlineWidth))
                    ctx.drawPath(using: .fillStroke)
                } else {
                    ctx.fillPath()
                }
            }
        }
    }

    private func drawTexts(_ batch: MarkBatch, _ alpha: [Float]?) {
        guard let spec = batch.font, let ink = batch.ink else { return }
        ctx.setFillColor(color(ink))
        let font = font(spec)
        for i in 0..<batch.count {
            if let alpha, alpha[i] == 0 { continue }
            if let alpha { ctx.setAlpha(CGFloat(alpha[i])) }
            drawText(
                batch.text[i], x: Double(batch.px[i]), y: Double(batch.py[i]), font: font,
                align: batch.align[i], baseline: .middle, rotate: nil)
        }
    }

    // MARK: Shapes

    private func draw(_ shape: Shape) {
        switch shape {
        case .line(let l):
            ctx.setStrokeColor(color(l.stroke))
            ctx.setLineWidth(CGFloat(l.strokeWidth))
            ctx.move(to: CGPoint(x: l.x1, y: l.y1))
            ctx.addLine(to: CGPoint(x: l.x2, y: l.y2))
            ctx.strokePath()
        case .rect(let r):
            ctx.saveGState()
            if let o = r.opacity { ctx.setAlpha(CGFloat(o)) }
            let rect = cgRect(r.rect)
            if let radii = r.radii, !radii.isZero {
                paint(fill: r.fill, stroke: r.stroke, width: r.strokeWidth) {
                    addRoundedRect(rect, radii)
                }
            } else {
                paint(fill: r.fill, stroke: r.stroke, width: r.strokeWidth) { ctx.addRect(rect) }
            }
            ctx.restoreGState()
        case .path(let p):
            guard let first = p.points.first else { return }
            ctx.saveGState()
            if let o = p.opacity { ctx.setAlpha(CGFloat(o)) }
            ctx.setLineJoin(.round)
            ctx.setLineCap(.round)
            paint(fill: p.fill, stroke: p.stroke, width: p.strokeWidth) {
                ctx.move(to: CGPoint(x: first.x, y: first.y))
                for pt in p.points.dropFirst() { ctx.addLine(to: CGPoint(x: pt.x, y: pt.y)) }
                if p.closed { ctx.closePath() }
            }
            ctx.restoreGState()
        case .circle(let c):
            ctx.saveGState()
            if let o = c.opacity { ctx.setAlpha(CGFloat(o)) }
            paint(fill: c.fill, stroke: c.stroke, width: c.strokeWidth) {
                ctx.addEllipse(
                    in: CGRect(x: c.cx - c.r, y: c.cy - c.r, width: c.r * 2, height: c.r * 2))
            }
            ctx.restoreGState()
        case .symbol(let s):
            ctx.saveGState()
            if let o = s.opacity { ctx.setAlpha(CGFloat(o)) }
            ctx.setLineJoin(.round)
            ctx.setLineCap(.round)
            paint(fill: s.fill, stroke: s.stroke, width: s.strokeWidth) {
                addSymbol(s.symbol, cx: s.cx, cy: s.cy, size: s.size)
            }
            ctx.restoreGState()
        case .text(let t):
            ctx.saveGState()
            ctx.setFillColor(color(t.fill))
            drawText(
                t.text, x: t.x, y: t.y, font: font(t.font), align: t.align, baseline: t.baseline,
                rotate: t.rotate)
            ctx.restoreGState()
        }
    }

    /// Fills and strokes the path `build` adds, the way `paint` does on the web's canvas
    private func paint(
        fill: String?, stroke: String?, width: Double?, _ build: () -> Void
    ) {
        if let fill {
            ctx.setFillColor(color(fill))
            build()
            ctx.fillPath()
        }
        if let stroke {
            ctx.setStrokeColor(color(stroke))
            ctx.setLineWidth(CGFloat(width ?? 1))
            build()
            ctx.strokePath()
        }
    }

    // MARK: Geometry

    private func cgRect(_ r: Rect) -> CGRect {
        CGRect(x: r.x, y: r.y, width: r.width, height: r.height)
    }

    /// A rounded rectangle with a radius per corner, as `CanvasRenderingContext2D.roundRect`
    /// reads them: scaled down together when they would overlap.
    private func addRoundedRect(_ r: CGRect, _ radii: CornerRadii) {
        var tl = CGFloat(radii.topLeft)
        var tr = CGFloat(radii.topRight)
        var br = CGFloat(radii.bottomRight)
        var bl = CGFloat(radii.bottomLeft)
        let scale = min(
            1, r.width / max(tl + tr, 1e-9), r.width / max(bl + br, 1e-9),
            r.height / max(tl + bl, 1e-9), r.height / max(tr + br, 1e-9))
        if scale < 1 {
            tl *= scale
            tr *= scale
            br *= scale
            bl *= scale
        }
        let minX = r.minX
        let minY = r.minY
        let maxX = r.maxX
        let maxY = r.maxY
        ctx.move(to: CGPoint(x: minX + tl, y: minY))
        ctx.addArc(
            tangent1End: CGPoint(x: maxX, y: minY), tangent2End: CGPoint(x: maxX, y: maxY),
            radius: tr)
        ctx.addArc(
            tangent1End: CGPoint(x: maxX, y: maxY), tangent2End: CGPoint(x: minX, y: maxY),
            radius: br)
        ctx.addArc(
            tangent1End: CGPoint(x: minX, y: maxY), tangent2End: CGPoint(x: minX, y: minY),
            radius: bl)
        ctx.addArc(
            tangent1End: CGPoint(x: minX, y: minY), tangent2End: CGPoint(x: maxX, y: minY),
            radius: tl)
        ctx.closePath()
    }

    private func addSymbol(_ name: SymbolName, cx: Double, cy: Double, size: Double) {
        let outline = SymbolPaths.segments(name, size: size)
        for segment in outline.segments {
            switch segment {
            case .move(let x, let y): ctx.move(to: CGPoint(x: cx + x, y: cy + y))
            case .line(let x, let y): ctx.addLine(to: CGPoint(x: cx + x, y: cy + y))
            case .circle(let r):
                ctx.addEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
            }
        }
        if outline.closed, case .line = outline.segments.last { ctx.closePath() }
    }

    // MARK: Text

    /// Draws `text` anchored at (x, y) the way a canvas does: `align` is the horizontal anchor
    /// and `baseline` the vertical one, measured from the em box.
    private func drawText(
        _ text: String, x: Double, y: Double, font: CTFont, align: TextAlign,
        baseline: TextBaseline, rotate: Double?
    ) {
        if text.isEmpty { return }
        let line = CoreTextFonts.line(text, font: font)
        let width = CTLineGetTypographicBounds(line, nil, nil, nil)
        let ascent = CTFontGetAscent(font)
        let descent = CTFontGetDescent(font)
        let dx: Double
        switch align {
        case .left: dx = 0
        case .center: dx = -width / 2
        case .right: dx = -width
        }
        let dy: Double
        switch baseline {
        case .alphabetic: dy = 0
        case .top: dy = ascent
        case .middle: dy = (ascent - descent) / 2
        case .bottom: dy = -descent
        }
        ctx.saveGState()
        ctx.translateBy(x: x, y: y)
        if let rotate, rotate != 0 { ctx.rotate(by: rotate * .pi / 180) }
        // Core Text draws y-up: flip the glyphs back in this y-down space
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        ctx.textPosition = CGPoint(x: dx, y: dy)
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }

    // MARK: Hover

    /// The hovered mark's outline, unless Hide took it away
    private func drawHover(_ state: InteractionState?) {
        guard let hover = state?.hover else { return }
        let id = keyID(hover)
        if state?.hidden.contains(where: { keyID($0) == id }) == true { return }
        drawHover(id)
    }

    /// The hover layer: a 1.5 px outline around the hovered marks, or a ringed dot on a line
    /// vertex.
    private func drawHover(_ id: String) {
        let ink = color(scene.style.hover)
        let surface = color(scene.style.surface)
        ctx.saveGState()
        ctx.setLineWidth(1.5)
        ctx.setStrokeColor(ink)
        for (b, batch) in scene.marks.enumerated() {
            for i in 0..<batch.count where keyID(batch.key[i]) == id {
                ctx.saveGState()
                let pane = scene.panes[batch.pane]
                if batch.series == nil, batch.kind != .text {
                    ctx.clip(
                        to: CGRect(
                            x: pane.rect.x - 2, y: pane.rect.y - 2, width: pane.rect.width + 4,
                            height: pane.rect.height + 4))
                }
                let bounds = batch.bounds(at: i)
                switch batch.kind {
                case .point:
                    let cx = bounds.x + bounds.width / 2
                    let cy = bounds.y + bounds.height / 2
                    ctx.setFillColor(palette[Int(batch.color[i])])
                    ctx.fillEllipse(in: CGRect(x: cx - 4.5, y: cy - 4.5, width: 9, height: 9))
                    ctx.setStrokeColor(surface)
                    ctx.setLineWidth(2)
                    ctx.strokeEllipse(in: CGRect(x: cx - 4.5, y: cy - 4.5, width: 9, height: 9))
                    ctx.setStrokeColor(ink)
                    ctx.setLineWidth(1.5)
                    ctx.strokeEllipse(in: CGRect(x: cx - 6, y: cy - 6, width: 12, height: 12))
                case .rect:
                    let r = CGRect(
                        x: CGFloat(batch.px[i]) - 0.75, y: CGFloat(batch.py[i]) - 0.75,
                        width: CGFloat(batch.pw[i]) + 1.5, height: CGFloat(batch.ph[i]) + 1.5)
                    if !batch.radii.isEmpty, !batch.radii[i].isZero {
                        addRoundedRect(r, batch.radii[i])
                        ctx.strokePath()
                    } else {
                        ctx.stroke(r)
                    }
                case .circle:
                    ctx.strokeEllipse(
                        in: CGRect(
                            x: bounds.x - 0.75, y: bounds.y - 0.75, width: bounds.width + 1.5,
                            height: bounds.height + 1.5))
                case .symbol:
                    addSymbol(
                        batch.symbol[i], cx: bounds.x + bounds.width / 2,
                        cy: bounds.y + bounds.height / 2, size: Double(batch.size[i]) * 1.35)
                    ctx.strokePath()
                case .text:
                    addRoundedRect(
                        CGRect(
                            x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height),
                        CornerRadii(topLeft: 3, topRight: 3, bottomRight: 3, bottomLeft: 3))
                    ctx.strokePath()
                }
                ctx.restoreGState()
                _ = b
            }
        }
        ctx.restoreGState()
    }
}
