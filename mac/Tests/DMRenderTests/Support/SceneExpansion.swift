import DMCore
import DMRender
import DMSpec
import Foundation

/// Expands a columnar scene into the web's one-node-per-mark form, so a small scene compares
/// shape by shape with the web's scene goldens (docs/mac/architecture.md §7.2).
enum SceneExpansion {
    static func json(_ scene: Scene) -> JSONValue {
        object([
            ("width", num(scene.width)), ("height", num(scene.height)),
            ("background", str(scene.background)), ("markType", str(scene.markType.rawValue)),
            ("under", .array(scene.under.map(shape))), ("over", .array(scene.over.map(shape))),
            ("panes", .array(scene.panes.map(pane))),
            ("marks", .array(marks(scene))),
            ("series", .array(scene.series.map(series))),
            ("headers", .array(scene.headers.map(header))),
            (
                "axes",
                .array(scene.axes.map { object([("id", str($0.id)), ("rect", rect($0.rect))]) })
            ),
            ("legends", .array(scene.legends.map(legend))),
            (
                "style",
                object([
                    ("hover", str(scene.style.hover)), ("surface", str(scene.style.surface)),
                    ("dimOpacity", num(scene.style.dimOpacity)),
                    (
                        "fonts",
                        object([
                            ("sans", str(scene.style.sansFont)),
                            ("mono", str(scene.style.monoFont)),
                        ])
                    ),
                ])
            ),
        ])
    }

    static func rect(_ r: Rect) -> JSONValue {
        object([
            ("x", num(r.x)), ("y", num(r.y)), ("width", num(r.width)), ("height", num(r.height)),
        ])
    }

    static func scalar(_ value: Scalar) -> JSONValue {
        switch value {
        case .string(let text): return .string(text)
        case .number(let n): return num(n)
        case .bool(let flag): return .bool(flag)
        case .null: return .null
        }
    }

    /// The `d` of a path as d3-shape writes it, numbers rounded to three decimals
    static func pathD(_ points: [Point], closed: Bool) -> String {
        func n(_ v: Double) -> String { jsString(jsRound(v * 1000) / 1000) }
        var d = ""
        for (i, p) in points.enumerated() { d += (i == 0 ? "M" : "L") + "\(n(p.x)),\(n(p.y))" }
        return closed ? d + "Z" : d
    }

    static func shape(_ s: Shape) -> JSONValue {
        var pairs: [(String, JSONValue)] = []
        func paint(_ fill: String?, _ stroke: String?, _ width: Double?, _ opacity: Double?) {
            if let fill { pairs.append(("fill", str(fill))) }
            if let stroke { pairs.append(("stroke", str(stroke))) }
            if let width { pairs.append(("strokeWidth", num(width))) }
            if let opacity { pairs.append(("opacity", num(opacity))) }
        }
        switch s {
        case .line(let l):
            pairs = [
                ("type", str("line")), ("x1", num(l.x1)), ("y1", num(l.y1)), ("x2", num(l.x2)),
                ("y2", num(l.y2)), ("stroke", str(l.stroke)), ("strokeWidth", num(l.strokeWidth)),
            ]
        case .rect(let r):
            pairs = [
                ("type", str("rect")), ("x", num(r.rect.x)), ("y", num(r.rect.y)),
                ("width", num(r.rect.width)), ("height", num(r.rect.height)),
            ]
            if let radii = r.radii {
                pairs.append(
                    (
                        "radii",
                        .array([
                            num(radii.topLeft), num(radii.topRight), num(radii.bottomRight),
                            num(radii.bottomLeft),
                        ])
                    ))
            }
            paint(r.fill, r.stroke, r.strokeWidth, r.opacity)
        case .path(let p):
            pairs = [("type", str("path")), ("d", str(pathD(p.points, closed: p.closed)))]
            paint(p.fill, p.stroke, p.strokeWidth, p.opacity)
        case .circle(let c):
            pairs = [
                ("type", str("circle")), ("cx", num(c.cx)), ("cy", num(c.cy)), ("r", num(c.r)),
            ]
            paint(c.fill, c.stroke, c.strokeWidth, c.opacity)
        case .symbol(let y):
            pairs = [
                ("type", str("symbol")), ("symbol", str(y.symbol.rawValue)), ("cx", num(y.cx)),
                ("cy", num(y.cy)), ("size", num(y.size)),
            ]
            paint(y.fill, y.stroke, y.strokeWidth, y.opacity)
        case .text(let t):
            pairs = [
                ("type", str("text")), ("x", num(t.x)), ("y", num(t.y)), ("text", str(t.text)),
                (
                    "font",
                    object([
                        ("size", num(t.font.size)), ("weight", num(Double(t.font.weight))),
                        ("family", str(t.font.family.rawValue)),
                    ])
                ),
                ("fill", str(t.fill)), ("align", str(t.align.rawValue)),
                ("baseline", str(t.baseline.rawValue)),
            ]
            if let rotate = t.rotate { pairs.append(("rotate", num(rotate))) }
        }
        return object(pairs)
    }

    static func pane(_ p: ScenePane) -> JSONValue {
        func scale(_ s: PaneScale) -> JSONValue {
            object([
                ("axis", str(s.axis)), ("field", str(s.field)), ("time", .bool(s.time)),
                ("domain", .array(s.domain.map(num))), ("range", .array(s.range.map(num))),
            ])
        }
        var pairs: [(String, JSONValue)] = [
            ("index", num(Double(p.index))), ("rect", rect(p.rect)), ("clip", .bool(p.clip)),
        ]
        if let x = p.x { pairs.append(("x", scale(x))) }
        if let y = p.y { pairs.append(("y", scale(y))) }
        return object(pairs)
    }

    static func header(_ h: SceneHeader) -> JSONValue {
        object([
            (
                "key",
                object([
                    ("axis", str(h.key.axis.rawValue)), ("path", .array(h.key.path.map(scalar))),
                ])
            ),
            ("rect", rect(h.rect)),
        ])
    }

    static func legend(_ l: SceneLegend) -> JSONValue {
        var pairs: [(String, JSONValue)] = [
            ("title", str(l.title)), ("kind", str(l.kind.rawValue)),
            (
                "entries",
                .array(
                    l.entries.map { e in
                        var p: [(String, JSONValue)] = [
                            ("label", str(e.label)), ("color", str(e.color)),
                            ("value", scalar(e.value)),
                        ]
                        if let symbol = e.symbol { p.append(("symbol", str(symbol.rawValue))) }
                        if let size = e.size { p.append(("size", num(size))) }
                        return object(p)
                    })
            ),
        ]
        if let stops = l.stops { pairs.append(("stops", .array(stops.map(str)))) }
        return object(pairs)
    }

    static func series(_ s: SceneSeries) -> JSONValue {
        object([
            ("pane", num(Double(s.pane))), ("clip", rect(s.clip)),
            ("shapes", .array(s.shapes.map(shape))),
            ("marks", .array(s.marks.map { num(Double($0)) })),
        ])
    }

    static func marks(_ scene: Scene) -> [JSONValue] {
        var out: [JSONValue] = []
        for (b, batch) in scene.marks.enumerated() {
            for i in 0..<batch.count {
                let ref = MarkRef(id: batch.firstID + i, batch: b, index: i)
                let bounds = batch.bounds(at: i)
                let color = scene.palette[Int(batch.color[i])]
                let key = batch.key[i]
                let tip = scene.tooltip(for: ref)
                var pairs: [(String, JSONValue)] = [
                    ("id", num(Double(ref.id))), ("row", num(Double(batch.row[i]))),
                    ("key", .array(key.map(scalar))), ("keyId", str(keyID(key))),
                    ("pane", num(Double(batch.pane))), ("bounds", rect(bounds)),
                    ("color", str(color)),
                    (
                        "tooltip",
                        object([
                            ("title", str(tip.title)),
                            (
                                "rows",
                                .array(
                                    tip.rows.map {
                                        object([("label", str($0.label)), ("value", str($0.value))])
                                    })
                            ),
                        ])
                    ),
                ]
                if let series = batch.series { pairs.append(("series", num(Double(series)))) }
                if let painted = paintedShape(batch, i, color: color, bounds: bounds) {
                    pairs.append(("shape", shape(painted)))
                }
                out.append(object(pairs))
            }
        }
        return out
    }

    /// What the web scene stores in `mark.shape`, rebuilt from the columns
    static func paintedShape(_ batch: MarkBatch, _ i: Int, color: String, bounds: Rect) -> Shape? {
        switch batch.kind {
        case .point: return nil
        case .rect:
            let r = Rect(
                x: Double(batch.px[i]), y: Double(batch.py[i]), width: Double(batch.pw[i]),
                height: Double(batch.ph[i]))
            return .rect(
                RectShape(
                    rect: r, radii: batch.radii.isEmpty ? nil : batch.radii[i], fill: color,
                    stroke: batch.outline,
                    strokeWidth: batch.outline == nil ? nil : batch.outlineWidth))
        case .circle:
            return .circle(
                CircleShape(
                    cx: bounds.x + bounds.width / 2, cy: bounds.y + bounds.height / 2,
                    r: bounds.width / 2, fill: color, stroke: batch.outline,
                    strokeWidth: batch.outline == nil ? nil : batch.outlineWidth))
        case .symbol:
            let symbol = batch.symbol[i]
            let cx = bounds.x + bounds.width / 2
            let cy = bounds.y + bounds.height / 2
            return .symbol(
                symbol == .times
                    ? SymbolShape(
                        symbol: symbol, cx: cx, cy: cy, size: Double(batch.size[i]), stroke: color,
                        strokeWidth: 2)
                    : SymbolShape(
                        symbol: symbol, cx: cx, cy: cy, size: Double(batch.size[i]), fill: color))
        case .text:
            return .text(
                TextShape(
                    x: Double(batch.px[i]), y: Double(batch.py[i]), text: batch.text[i],
                    font: batch.font!, fill: batch.ink!, align: batch.align[i], baseline: .middle))
        }
    }
}
