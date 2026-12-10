import DMCore
import DMSpec
import Foundation

// buildScene: pane layout + rows + encoding in, scene out. Pure: Foundation only, no clock,
// no fonts (text width comes in as a parameter). A port of src/render/scene.ts.
//
// How the frame is laid out (VizQL's pane grid, vizql.md §4):
//
//   ┌ pad ─────────────────────────────────────────────────────────┐
//   │ corner           │ column headers, one band per depth        │
//   │ row headers │ y  │ ┌ pane ┬ pane ┬ pane ┐                     │
//   │ one column  │ ax │ ├ pane ┼ pane ┼ pane ┤  panes share size   │
//   │ per depth   │ is │ └──────┴──────┴──────┘                     │
//   │                  │ x axis (ticks + title), one per pane column │
//   └──────────────────────────────────────────────────────────────┘
//
// Heights are fixed first (header bands, x axis), which fixes the pane height and so the y
// ticks, which fix the y axis width, which fixes the pane width and the x ticks.

private let pad = 8.0
private let headerBand = 26.0
private let headerPad = 8.0
private let headerMax = 200.0
private let tickGap = 6.0
private let axisTitle = 18.0
/// Bars never fill their slot (dataviz: cap at 24px, let the rest be air)
private let barMax = 24.0
private let barFill = 0.62
/// Surface gap between touching marks
private let gap = 2.0
private let radius = 4.0
private let dim = 0.22
/// Mark area in px² for circles, squares and shapes without a Size field
private let defaultSize = 64.0

/// Smallest and largest mark area in px² that Size maps to
private func sizeRange(_ markType: RenderMarkType) -> (Double, Double) {
    markType == .circle ? (16, 900) : (24, 900)
}

public func buildScene(
    layout: PaneLayout, rows: [Row], encoding: RenderEncoding, options: BuildOptions
) -> Scene {
    var builder = SceneBuilder(layout: layout, rows: rows, enc: encoding, opts: options)
    return builder.build()
}

private struct SceneBuilder {
    let layout: PaneLayout
    let rows: [Row]
    let enc: RenderEncoding
    let opts: BuildOptions
    let theme: ChartTheme
    let measureText: MeasureText

    // Fonts
    let tickFont: FontSpec
    let titleFont: FontSpec
    let headerFont: FontSpec
    let outerHeaderFont: FontSpec
    let cornerFont: FontSpec
    let labelFont: FontSpec
    let textFont: FontSpec

    // Frame
    var nRows = 1
    var nCols = 1
    var rowAxis: [Axis?] = []
    var colAxis: [Axis?] = []
    var yScales: [AxisId: AxisScale] = [:]
    var xScales: [AxisId: AxisScale] = [:]
    var inset = 0.0
    var left = 0.0
    var top = 0.0
    var paneW = 0.0
    var paneH = 0.0
    var grid = Rect.zero

    var under: [Shape] = []
    var over: [Shape] = []
    var batches: [MarkBatch] = []
    var palette: [String] = []
    var paletteIndex: [String: UInt32] = [:]
    var nextID = 0
    var series: [SceneSeries] = []

    init(layout: PaneLayout, rows: [Row], enc: RenderEncoding, opts: BuildOptions) {
        self.layout = layout
        self.rows = rows
        self.enc = enc
        self.opts = opts
        self.theme = opts.theme
        self.measureText = opts.measureText
        tickFont = FontSpec(size: theme.fontSize.xs, weight: 400)
        titleFont = FontSpec(size: theme.fontSize.sm, weight: 500)
        headerFont = FontSpec(size: theme.fontSize.md, weight: 400)
        outerHeaderFont = FontSpec(size: theme.fontSize.md, weight: 500)
        cornerFont = FontSpec(size: theme.fontSize.xs, weight: 500)
        labelFont = FontSpec(size: theme.fontSize.xs, weight: 400)
        textFont = FontSpec(size: theme.fontSize.sm, weight: 400)
    }

    // MARK: Context helpers

    func fontString(_ f: FontSpec) -> String {
        cssFont(f, sans: theme.font, mono: theme.monoFont)
    }

    func measure(_ text: String, _ f: FontSpec) -> Double {
        measureText(text, fontString(f))
    }

    func label(_ field: String) -> String {
        enc.fields[field]?.label ?? field
    }

    func fmt(_ field: String, _ value: Scalar) -> String {
        formatValue(value, enc.fields[field]?.format)
    }

    func headerText(_ node: HeaderNode) -> String {
        node.label ?? fmt(node.field, node.value)
    }

    func fit(_ text: String, _ width: Double, _ f: FontSpec) -> String {
        fitText(text, maxWidth: width, font: fontString(f), measure: measureText)
    }

    func crisp(_ v: Double) -> Double { jsRoundLocal(v) + 0.5 }

    func hline(_ y: Double, _ x1: Double, _ x2: Double, _ stroke: String) -> Shape {
        .line(
            LineShape(x1: x1, y1: crisp(y), x2: x2, y2: crisp(y), stroke: stroke, strokeWidth: 1))
    }

    func vline(_ x: Double, _ y1: Double, _ y2: Double, _ stroke: String) -> Shape {
        .line(
            LineShape(x1: crisp(x), y1: y1, x2: crisp(x), y2: y2, stroke: stroke, strokeWidth: 1))
    }

    func text(
        _ value: String, _ x: Double, _ y: Double, _ font: FontSpec, _ fill: String,
        _ align: TextAlign = .center, _ baseline: TextBaseline = .middle, rotate: Double? = nil
    ) -> Shape {
        .text(
            TextShape(
                x: x, y: y, text: value, font: font, fill: fill, align: align, baseline: baseline,
                rotate: rotate))
    }

    func cellRect(_ row: Int, _ col: Int) -> Rect {
        Rect(
            x: left + Double(col) * paneW, y: top + Double(row) * paneH, width: paneW,
            height: paneH)
    }

    // MARK: Build

    mutating func build() -> Scene {
        let size = opts.size
        let rowH = flattenHeaders(layout.rowHeaders)
        let colH = flattenHeaders(layout.colHeaders)
        nRows = max(1, rowH.leaves.count, layout.panes.map { $0.row + 1 }.max() ?? 0)
        nCols = max(1, colH.leaves.count, layout.panes.map { $0.col + 1 }.max() ?? 0)
        var axesById: [AxisId: Axis] = [:]
        for a in layout.axes { axesById[a.id] = a }
        rowAxis = [Axis?](repeating: nil, count: nRows)
        colAxis = [Axis?](repeating: nil, count: nCols)
        for p in layout.panes {
            if let id = p.yAxis, rowAxis[p.row] == nil { rowAxis[p.row] = axesById[id] }
            if let id = p.xAxis, colAxis[p.col] == nil { colAxis[p.col] = axesById[id] }
        }
        let hasY = rowAxis.contains { $0 != nil }
        let hasX = colAxis.contains { $0 != nil }
        let markType = enc.markType
        inset = markType == .bar || markType == .area ? 0 : 8

        // Heights first.
        let colHeaderH = Double(colH.depth) * headerBand
        let xAxisH = hasX ? tickGap + tickFont.size + 4 + axisTitle + 2 : 0
        top = pad + colHeaderH
        let gridH = max(0, size.height - top - xAxisH - pad)
        paneH = gridH / Double(nRows)

        // y scales and the gutter they need.
        for case let a? in rowAxis where yScales[a.id] == nil {
            yScales[a.id] = axisScale(
                a, info: enc.fields[a.field], length: paneH - 2 * inset, measure: measureText,
                tickFont: fontString(tickFont))
        }
        var yTickW = 0.0
        for s in yScales.values {
            for t in s.ticks { yTickW = max(yTickW, measure(t.label, tickFont)) }
        }
        let yAxisW = hasY ? axisTitle + 4 + yTickW.rounded(.up) + tickGap : 0

        // Row header columns.
        var rowColW: [Double] = []
        for s in rowH.spans {
            let f = s.depth < rowH.depth - 1 ? outerHeaderFont : headerFont
            let w = measure(headerText(s.node), f) + 2 * headerPad
            while rowColW.count <= s.depth { rowColW.append(32) }
            rowColW[s.depth] = min(headerMax, max(rowColW[s.depth], w))
        }
        if colHeaderH > 0 {
            for (d, f) in rowH.fields.enumerated() {
                let w = measure(label(f), cornerFont) + 2 * headerPad
                rowColW[d] = min(headerMax, max(rowColW[d], w))
            }
        }
        let rowHeaderW = rowColW.reduce(0, +)
        left = pad + rowHeaderW + yAxisW
        let gridW = max(0, size.width - left - pad)
        paneW = gridW / Double(nCols)
        grid = Rect(x: left, y: top, width: gridW, height: gridH)

        for case let a? in colAxis where xScales[a.id] == nil {
            xScales[a.id] = axisScale(
                a, info: enc.fields[a.field], length: paneW - 2 * inset, measure: measureText,
                tickFont: fontString(tickFont))
        }

        var headers: [SceneHeader] = []
        var sceneAxes: [SceneAxis] = []

        // Gridlines per pane, along its axes.
        for p in layout.panes {
            let r = cellRect(p.row, p.col)
            if let ys = yScale(p) {
                for t in ys.ticks {
                    let y = r.y + r.height - inset - t.norm * (r.height - 2 * inset)
                    under.append(hline(y, r.x, r.x + r.width, theme.grid))
                }
            }
            if let xs = xScale(p) {
                for t in xs.ticks {
                    let x = r.x + inset + t.norm * (r.width - 2 * inset)
                    under.append(vline(x, r.y, r.y + r.height, theme.grid))
                }
            }
        }

        // Pane dividers: between outer header groups, and between panes that each carry an
        // axis (small multiples, concatenated measures). Text tables rule every row.
        let rowBreaks = breaks(rowH, nRows, hasY || markType == .text)
        let colBreaks = breaks(colH, nCols, hasX)
        for r in rowBreaks {
            under.append(hline(top + Double(r) * paneH, pad, left + gridW, theme.rule))
        }
        for c in colBreaks {
            under.append(
                vline(
                    left + Double(c) * paneW, pad, top + gridH + (hasX ? xAxisH - 4 : 0),
                    theme.rule))
        }

        // Axes: y per pane row, x per pane column.
        for row in 0..<nRows {
            guard let a = rowAxis[row], let s = yScales[a.id] else { continue }
            let r = cellRect(row, 0)
            let ax = left - yAxisW
            sceneAxes.append(
                SceneAxis(id: a.id, rect: Rect(x: ax, y: r.y, width: yAxisW, height: r.height)))
            // A label that would spill into the next pane row is dropped, not moved: a label
            // off its gridline misreads the value.
            let half = tickFont.size / 2
            for t in s.ticks {
                let y = r.y + r.height - inset - t.norm * (r.height - 2 * inset)
                if row > 0 && y - half < r.y { continue }
                if row < nRows - 1 && y + half > r.y + r.height { continue }
                over.append(text(t.label, left - tickGap, y, tickFont, theme.ink2, .right, .middle))
            }
            let title = fit(s.title, r.height - 8, titleFont)
            if !title.isEmpty {
                over.append(
                    text(
                        title, ax + axisTitle / 2, r.y + r.height / 2, titleFont, theme.ink2,
                        rotate: -90))
            }
        }
        for col in 0..<nCols {
            guard let a = colAxis[col], let s = xScales[a.id] else { continue }
            let r = cellRect(0, col)
            let ay = top + gridH
            sceneAxes.append(
                SceneAxis(id: a.id, rect: Rect(x: r.x, y: ay, width: r.width, height: xAxisH)))
            // Same rule between pane columns; at the outer edge the label is nudged inside.
            for t in s.ticks {
                var x = r.x + inset + t.norm * (r.width - 2 * inset)
                let half = measure(t.label, tickFont) / 2
                if col > 0 && x - half < r.x { continue }
                if col < nCols - 1 && x + half > r.x + r.width { continue }
                if col == nCols - 1 { x = min(x, size.width - 2 - half) }
                over.append(text(t.label, x, ay + tickGap, tickFont, theme.ink2, .center, .top))
            }
            let title = fit(s.title, r.width - 8, titleFont)
            if !title.isEmpty {
                over.append(
                    text(
                        title, r.x + r.width / 2, ay + xAxisH - 2, titleFont, theme.ink2, .center,
                        .bottom))
            }
        }

        // Row headers: one column per depth. The innermost sits against the panes, right
        // aligned like an axis label; outer groups read top-down.
        var hx = pad
        for d in 0..<rowH.depth {
            let w = rowColW[d]
            let inner = d == rowH.depth - 1
            let f = inner ? headerFont : outerHeaderFont
            for s in rowH.spans where s.depth == d {
                let rect = Rect(
                    x: hx, y: top + Double(s.start) * paneH, width: w,
                    height: Double(s.end - s.start) * paneH)
                headers.append(
                    SceneHeader(
                        key: HeaderKey(axis: .row, path: s.path.map(\.value)), rect: rect))
                let text = fit(headerText(s.node), w - 2 * headerPad, f)
                if text.isEmpty || rect.height < f.size { continue }
                // Outer groups line up with their first row, so the eye reads across.
                let y = inner ? rect.y + rect.height / 2 : rect.y + min(paneH, rect.height) / 2
                over.append(
                    inner
                        ? self.text(text, hx + w - headerPad, y, f, theme.ink, .right, .middle)
                        : self.text(text, hx + headerPad, y, f, theme.ink, .left, .middle))
            }
            if colHeaderH > 0 {
                let title = fit(label(rowH.fields[d]), w - 2 * headerPad, cornerFont)
                if !title.isEmpty {
                    over.append(
                        text(
                            title, hx + headerPad, top - headerBand / 2, cornerFont, theme.ink2,
                            .left, .middle))
                }
            }
            hx += w
        }

        // Column headers: one band per depth, labels centred over their panes.
        for s in colH.spans {
            let f = s.depth < colH.depth - 1 ? outerHeaderFont : headerFont
            let rect = Rect(
                x: left + Double(s.start) * paneW, y: pad + Double(s.depth) * headerBand,
                width: Double(s.end - s.start) * paneW, height: headerBand)
            headers.append(
                SceneHeader(key: HeaderKey(axis: .col, path: s.path.map(\.value)), rect: rect))
            let label = fit(headerText(s.node), rect.width - 8, f)
            if !label.isEmpty {
                over.append(
                    text(
                        label, rect.x + rect.width / 2, rect.y + rect.height / 2, f, theme.ink,
                        .center, .middle))
            }
        }
        if colH.depth > 0 { under.append(hline(top, left, left + gridW, theme.rule)) }

        // Marks.
        let color = colorScale(
            enc.color, rows: rows, markType: markType, theme: theme,
            info: enc.color.flatMap { enc.fields[$0.field] })
        let colorOf = color
        let keyFields = enc.key ?? defaultKey(rowH, colH)
        self.keyFields = keyFields
        tooltips = makeTooltipSource(rowH, colH)

        switch markType {
        case .bar: buildBars(colorOf)
        case .line, .area: buildLines(colorOf, kind: markType)
        default: buildPoints(colorOf)
        }

        // Zero baseline for bars and areas, over the gridlines.
        if markType == .bar || markType == .area {
            for p in layout.panes {
                let r = cellRect(p.row, p.col)
                let ys = yScale(p)
                let xs = xScale(p)
                let along = barAxisOf(xs != nil, ys != nil)
                if along == .y, let ys {
                    under.append(
                        hline(
                            r.y + r.height - inset - ys.zero * (r.height - 2 * inset), r.x,
                            r.x + r.width, theme.axis))
                }
                if along == .x, let xs {
                    under.append(
                        vline(
                            r.x + inset + xs.zero * (r.width - 2 * inset), r.y, r.y + r.height,
                            theme.axis))
                }
            }
        }

        var legends: [SceneLegend] = []
        if var legend = color.legend {
            let sameField = enc.shape != nil && enc.shape?.field == enc.color?.field
            if let shape = enc.shape, sameField {
                // One field on colour and shape: one legend with both.
                let sh = ShapeScale(shape, rows: rows)
                for i in legend.entries.indices {
                    legend.entries[i].symbol = sh.shape(of: legend.entries[i].value)
                }
            }
            if legend.kind == .categorical { legend.field = enc.color?.field }
            legends.append(legend)
        }
        let sameField = enc.shape != nil && enc.shape?.field == enc.color?.field
        if let shape = enc.shape, !(sameField && color.legend != nil) {
            let sh = ShapeScale(shape, rows: rows)
            legends.append(
                SceneLegend(
                    title: label(shape.field), kind: .categorical,
                    entries: sh.domain.map {
                        LegendEntry(
                            label: fmt(shape.field, $0), color: theme.ink2, value: $0,
                            symbol: sh.shape(of: $0), size: nil)
                    }, stops: nil, field: shape.field))
        }

        // Size: only marks drawn as glyphs scale with it (not bars, lines, areas or text).
        let sized = markType == .circle || markType == .square || markType == .shape
        if let sizeEnc = enc.size, sized { legends.append(sizeLegend(sizeEnc, markType)) }

        // Clip a pane only when something pokes out of it: clipping costs a save/restore.
        var panes: [ScenePane] = layout.panes.enumerated().map { index, p in
            let rect = cellRect(p.row, p.col)
            return ScenePane(
                index: index, rect: rect, clip: false,
                x: xScale(p).map { paneScale($0, (rect.x + inset, rect.x + rect.width - inset)) },
                y: yScale(p).map { paneScale($0, (rect.y + rect.height - inset, rect.y + inset)) })
        }
        for batch in batches {
            let r = panes[batch.pane].rect
            for i in 0..<batch.count {
                let b = batch.bounds(at: i)
                // Bounds are stored as Float; compare with a little slack so a mark flush with
                // its pane edge does not count as poking out
                if b.x < r.x - 1e-4 || b.y < r.y - 1e-4 || b.maxX > r.maxX + 1e-4
                    || b.maxY > r.maxY + 1e-4
                {
                    panes[batch.pane].clip = true
                    break
                }
            }
        }

        return Scene(
            width: size.width, height: size.height, background: theme.surface, markType: markType,
            under: under, over: over, panes: panes, marks: batches, palette: palette,
            series: series, headers: headers, axes: sceneAxes, legends: legends,
            style: SceneStyle(
                hover: theme.ink, surface: theme.surface, dimOpacity: dim, sansFont: theme.font,
                monoFont: theme.monoFont),
            tooltips: tooltips)
    }

    var keyFields: [String] = []
    var tooltips = TooltipSource()

    func yScale(_ p: Pane) -> AxisScale? {
        rowAxis[p.row].flatMap { yScales[$0.id] }
    }

    func xScale(_ p: Pane) -> AxisScale? {
        colAxis[p.col].flatMap { xScales[$0.id] }
    }

    func paneScale(_ s: AxisScale, _ range: (Double, Double)) -> PaneScale {
        PaneScale(
            axis: s.axis.id, field: s.axis.field, time: s.time, domain: [s.domain.0, s.domain.1],
            range: [range.0, range.1])
    }

    /// Leaf indices where a divider goes: outer group boundaries, or every boundary.
    func breaks(_ h: HeaderGrid, _ n: Int, _ every: Bool) -> [Int] {
        if every { return n > 1 ? Array(1..<n) : [] }
        if h.depth < 2 { return [] }
        var out = Set<Int>()
        for s in h.spans where s.depth < h.depth - 1 && s.start > 0 { out.insert(s.start) }
        return out.sorted()
    }

    func defaultKey(_ rowH: HeaderGrid, _ colH: HeaderGrid) -> [String] {
        var out = rowH.fields + colH.fields
        if let color = enc.color, color.type == .discrete { out.append(color.field) }
        if let shape = enc.shape { out.append(shape.field) }
        out += enc.detail
        if let path = enc.path { out.append(path) }
        var seen = Set<String>()
        return out.filter { seen.insert($0).inserted }
    }

    func makeTooltipSource(_ rowH: HeaderGrid, _ colH: HeaderGrid) -> TooltipSource {
        var fields: [String] = layout.axes.map(\.field)
        if let color = enc.color, color.type == .continuous { fields.append(color.field) }
        if let size = enc.size { fields.append(size.field) }
        fields += enc.label
        fields += enc.tooltip
        var seen = Set<String>()
        fields = fields.filter { seen.insert($0).inserted }
        var source = TooltipSource()
        source.rows = rows
        source.paneTitles = layout.panes.map { p in
            let r = p.row < rowH.leaves.count ? rowH.leaves[p.row] : []
            let c = p.col < colH.leaves.count ? colH.leaves[p.col] : []
            return (r + c).map(headerText)
        }
        if let color = enc.color, color.type == .discrete {
            source.colorField = color.field
            source.colorFormat = enc.fields[color.field]?.format
        }
        source.fallbackTitle = label(enc.markType.rawValue)
        source.lines = fields.map {
            TooltipSource.Line(label: label($0), field: $0, format: enc.fields[$0]?.format)
        }
        return source
    }

    func barAxisOf(_ hasX: Bool, _ hasY: Bool) -> RenderEncoding.BarAxis? {
        if hasX && hasY { return enc.barAxis ?? .y }
        if hasY { return .y }
        if hasX { return .x }
        return nil
    }

    func sizeLegend(_ sizeEnc: SizeEncoding, _ markType: RenderMarkType) -> SceneLegend {
        let sizeOf = SizeScale(
            sizeEnc, rows: rows, range: sizeRange(markType), fallback: defaultSize)
        let symbol: SymbolName = markType == .square ? .square : .circle
        var values: [Scalar]
        if sizeEnc.type == .discrete {
            values = discreteDomain(rows, field: sizeEnc.field, given: sizeEnc.domain)
        } else {
            var lo = Double.infinity
            var hi = -Double.infinity
            for row in rows {
                if case .number(let v)? = row[sizeEnc.field] {
                    lo = min(lo, v)
                    hi = max(hi, v)
                }
            }
            if lo == .infinity {
                lo = 0
                hi = 0
            }
            values = lo == hi ? [.number(hi)] : [.number(lo), .number((lo + hi) / 2), .number(hi)]
        }
        return SceneLegend(
            title: label(sizeEnc.field), kind: .size,
            entries: values.map { value in
                LegendEntry(
                    label: fmt(sizeEnc.field, value), color: theme.ink3, value: value,
                    symbol: symbol, size: sizeOf([sizeEnc.field: value]))
            }, stops: nil)
    }

    // MARK: Marks

    mutating func paletteID(_ color: String) -> UInt32 {
        if let id = paletteIndex[color] { return id }
        let id = UInt32(palette.count)
        palette.append(color)
        paletteIndex[color] = id
        return id
    }

    /// Where a pane sits and how values map into it
    struct PanePos {
        var rect: Rect
        var xs: AxisScale?
        var ys: AxisScale?
        var inset: Double

        func px(_ v: Scalar) -> Double {
            xs.map { rect.x + inset + $0.norm(v) * (rect.width - 2 * inset) } ?? .nan
        }

        func py(_ v: Scalar) -> Double {
            ys.map { rect.y + rect.height - inset - $0.norm(v) * (rect.height - 2 * inset) }
                ?? .nan
        }
    }

    func panePos(_ p: Pane) -> PanePos {
        PanePos(rect: cellRect(p.row, p.col), xs: xScale(p), ys: yScale(p), inset: inset)
    }

    func num(_ v: Scalar?) -> Double {
        if case .number(let n)? = v, n.isFinite { return n }
        return 0
    }

    func labelText(_ row: Row) -> String {
        enc.label.map { fmt($0, row[$0] ?? .null) }.joined(separator: " · ")
    }

    func markKey(_ row: Row) -> MarkKey {
        keyFields.map { row[$0] ?? .null }
    }

    /// Whichever of the theme's surface and ink reads best on a mark's fill
    func inkOn(_ fill: String) -> String {
        let light = luminance(fill) > 0.4
        let surfaceIsDark = luminance(theme.surface) < luminance(theme.ink)
        let dark = surfaceIsDark ? theme.surface : theme.ink
        let bright = surfaceIsDark ? theme.ink : theme.surface
        return light ? dark : bright
    }

    /// Relative luminance of a #rrggbb colour, 0 (black) to 1 (white). Other formats count as mid.
    func luminance(_ color: String) -> Double {
        let chars = Array(color.utf8)
        guard chars.count == 7, chars[0] == UInt8(ascii: "#"),
            let value = Int(String(color.dropFirst()), radix: 16),
            color.dropFirst().allSatisfy(\.isHexDigit)
        else { return 0.5 }
        func channel(_ shift: Int) -> Double {
            let c = Double((value >> shift) & 0xff) / 255
            return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }

    func insetRect(_ r: Rect, _ by: Double) -> Rect {
        Rect(
            x: r.x + by, y: r.y + by, width: max(0, r.width - 2 * by),
            height: max(0, r.height - 2 * by))
    }

    mutating func newBatch(
        _ kind: MarkBatch.Kind, pane: Int, series: Int? = nil, clip: Rect, outline: String? = nil,
        outlineWidth: Double = 0, font: FontSpec? = nil, ink: String? = nil
    ) -> Int {
        batches.append(
            MarkBatch(
                kind: kind, pane: pane, series: series, firstID: nextID, clip: clip,
                outline: outline, outlineWidth: outlineWidth, font: font, ink: ink))
        return batches.count - 1
    }

    /// Adds the common columns of one mark and returns its index in the batch
    mutating func addMark(
        _ b: Int, bounds: Rect, color: String, row ri: UInt32, key: MarkKey
    ) {
        let id = paletteID(color)
        batches[b].bx.append(Float(bounds.x))
        batches[b].by.append(Float(bounds.y))
        batches[b].bw.append(Float(bounds.width))
        batches[b].bh.append(Float(bounds.height))
        batches[b].color.append(id)
        batches[b].row.append(ri)
        batches[b].key.append(key)
        nextID += 1
    }

    /// Drops a batch that ended up with no marks
    mutating func dropIfEmpty(_ b: Int) {
        if batches[b].count == 0, b == batches.count - 1 { batches.removeLast() }
    }

    // MARK: Bars

    mutating func buildBars(_ colors: ColorScale) {
        let stack = enc.stack ?? true
        for (paneIndex, p) in layout.panes.enumerated() {
            let pos = panePos(p)
            let along = barAxisOf(pos.xs != nil, pos.ys != nil)
            let rect = pos.rect
            guard let along else {
                // No axis at all: a bar has nothing to grow along, so it fills the cell.
                let b = newBatch(.rect, pane: paneIndex, clip: rect)
                for ri in p.marks {
                    let row = rows[Int(ri)]
                    let fill = colors.color(row)
                    let r = insetRect(rect, gap / 2)
                    addMark(b, bounds: r, color: fill, row: ri, key: markKey(row))
                    appendRect(b, r)
                }
                dropIfEmpty(b)
                continue
            }
            let vertical = along == .y
            let valueScale = vertical ? pos.ys! : pos.xs!
            let valueField = valueScale.axis.field
            let crossScale = vertical ? pos.xs : pos.ys
            let toPx: (Scalar) -> Double = { vertical ? pos.py($0) : pos.px($0) }
            let crossToPx: (Scalar) -> Double = { vertical ? pos.px($0) : pos.py($0) }
            func crossPx(_ row: Row) -> Double {
                if let crossScale { return crossToPx(row[crossScale.axis.field] ?? .null) }
                return vertical ? rect.x + rect.width / 2 : rect.y + rect.height / 2
            }
            let zeroPx =
                vertical
                ? rect.y + rect.height - inset - valueScale.zero * (rect.height - 2 * inset)
                : rect.x + inset + valueScale.zero * (rect.width - 2 * inset)

            // Thickness: a share of the slot, capped.
            var slot = vertical ? rect.width : rect.height
            if crossScale != nil {
                var centers = Set<Double>()
                for ri in p.marks {
                    let c = jsRoundLocal(crossPx(rows[Int(ri)]) * 10) / 10
                    if c.isFinite { centers.insert(c) }
                }
                let sorted = centers.sorted()
                if sorted.count > 1 {
                    for i in 1..<sorted.count { slot = min(slot, sorted[i] - sorted[i - 1]) }
                }
            }
            let thick = max(1, min(barMax, slot * barFill))

            // Stack per cross position, positives up and negatives down, in row order.
            struct GroupKey: Hashable {
                var c10: Int
                var negative: Bool
            }
            struct Seg {
                var ri: UInt32
                var row: Row
                var c: Double
                var v0: Double
                var v1: Double
                var group: GroupKey
            }
            var segs: [Seg] = []
            segs.reserveCapacity(p.marks.count)
            var acc: [GroupKey: (pos: Double, neg: Double)] = [:]
            for ri in p.marks {
                let row = rows[Int(ri)]
                let v = num(row[valueField])
                let c = crossPx(row)
                let group = GroupKey(
                    c10: c.isFinite ? Int(jsRoundLocal(c * 10)) : Int.min, negative: v < 0)
                var v0 = 0.0
                if stack {
                    var a = acc[group] ?? (0, 0)
                    v0 = v < 0 ? a.neg : a.pos
                    if v < 0 { a.neg += v } else { a.pos += v }
                    acc[group] = a
                }
                segs.append(Seg(ri: ri, row: row, c: c, v0: v0, v1: v0 + v, group: group))
            }
            var outer: [GroupKey: Int] = [:]
            for (i, s) in segs.enumerated() {
                if let prev = outer[s.group], abs(s.v1) < abs(segs[prev].v1) { continue }
                outer[s.group] = i
            }

            let b = newBatch(.rect, pane: paneIndex, clip: rect)
            for (i, s) in segs.enumerated() {
                let a = s.v0 == 0 ? zeroPx : toPx(.number(s.v0))
                let bb = toPx(.number(s.v1))
                if !a.isFinite || !bb.isFinite || !s.c.isFinite { continue }
                let isOuter = outer[s.group] == i
                let atBase = s.v0 == 0
                // Surface gap between stacked segments: each inner edge gives up half of it.
                let signed = bb - a
                let dir = signed > 0 ? 1.0 : (signed < 0 ? -1.0 : -1.0)
                let start = a + (atBase || !stack ? 0 : (dir * gap) / 2)
                let end = bb - (isOuter || !stack ? 0 : (dir * gap) / 2)
                let lo = min(start, end)
                let len = max(0, abs(end - start))
                let r = min(radius, thick / 2, len)
                let positive = s.v1 >= s.v0
                var radii = CornerRadii.zero
                if isOuter || !stack {
                    if vertical {
                        radii =
                            positive
                            ? CornerRadii(topLeft: r, topRight: r, bottomRight: 0, bottomLeft: 0)
                            : CornerRadii(topLeft: 0, topRight: 0, bottomRight: r, bottomLeft: r)
                    } else {
                        radii =
                            positive
                            ? CornerRadii(topLeft: 0, topRight: r, bottomRight: r, bottomLeft: 0)
                            : CornerRadii(topLeft: r, topRight: 0, bottomRight: 0, bottomLeft: r)
                    }
                }
                let box =
                    vertical
                    ? Rect(x: s.c - thick / 2, y: lo, width: thick, height: len)
                    : Rect(x: lo, y: s.c - thick / 2, width: len, height: thick)
                let fill = colors.color(s.row)
                var bounds = box
                if vertical {
                    bounds.y = min(box.y, zeroPx - 1)
                    bounds.height = max(box.height, 1)
                } else {
                    bounds.width = max(box.width, 1)
                }
                addMark(b, bounds: bounds, color: fill, row: s.ri, key: markKey(s.row))
                appendRect(b, box, radii)

                // A stacked segment shows its label inside, when the text fits
                let segmented = stack && segs.count > 1
                let labelString = labelText(s.row)
                if !labelString.isEmpty && segmented {
                    let font = labelFont
                    let width = measure(labelString, font)
                    let fits =
                        vertical
                        ? width + 6 <= thick && font.size + 4 <= len
                        : width + 8 <= len && font.size + 4 <= thick
                    if fits {
                        over.append(
                            text(
                                labelString, box.x + box.width / 2, box.y + box.height / 2, font,
                                inkOn(fill), .center, .middle))
                    }
                } else if !labelString.isEmpty {
                    // Value at the tip of an unstacked bar
                    let tip = positive ? max(start, end) : min(start, end)
                    over.append(
                        vertical
                            ? text(
                                labelString, s.c,
                                positive ? min(start, end) - 4 : max(start, end) + 4, labelFont,
                                theme.ink2, .center, positive ? .bottom : .top)
                            : text(
                                labelString, tip + (positive ? 4 : -4), s.c, labelFont,
                                theme.ink2, positive ? .left : .right, .middle))
                }
            }
            dropIfEmpty(b)
        }
    }

    mutating func appendRect(_ b: Int, _ r: Rect, _ radii: CornerRadii? = nil) {
        batches[b].px.append(Float(r.x))
        batches[b].py.append(Float(r.y))
        batches[b].pw.append(Float(r.width))
        batches[b].ph.append(Float(r.height))
        if let radii { batches[b].radii.append(radii) }
    }

    // MARK: Lines and areas

    /// Lines and areas. One series per colour and detail value. With an axis on both sides the
    /// series lives in one pane. With only a value axis (a discrete date on Columns, say) the
    /// points sit at pane centres and the line runs across the panes of that row.
    mutating func buildLines(_ colors: ColorScale, kind: RenderMarkType) {
        let stack = kind == .area && (enc.stack ?? true)
        var seriesFields: [String] = []
        if let color = enc.color, color.type == .discrete { seriesFields.append(color.field) }
        seriesFields += enc.detail

        struct Pt {
            var ri: UInt32
            var row: Row
            var x: Double
            var y: Double
            var base: Double
            var order: Double
            var pane: Int
        }
        struct Group {
            var clip: Rect
            var vertical: Bool
            var pane: Int
            var pts: [Pt]
            var fill: String
        }
        var groups: [Group] = []
        var groupIndex: [String: Int] = [:]
        struct StackKey: Hashable {
            var band: String
            var c10: Int
        }
        var stacks: [StackKey: (pos: Double, neg: Double)] = [:]

        for (paneIndex, p) in layout.panes.enumerated() {
            let pos = panePos(p)
            let rect = pos.rect
            // The value runs along y unless only x has an axis.
            let vertical = pos.ys != nil || pos.xs == nil
            let valueScale = vertical ? pos.ys : pos.xs
            let crossScale = vertical ? pos.xs : pos.ys
            let band = crossScale != nil ? "p\(paneIndex)" : (vertical ? "r\(p.row)" : "c\(p.col)")
            let clip: Rect
            if crossScale != nil {
                clip = rect
            } else if vertical {
                clip = Rect(x: grid.x, y: rect.y, width: grid.width, height: rect.height)
            } else {
                clip = Rect(x: rect.x, y: grid.y, width: rect.width, height: grid.height)
            }
            let zero: Double
            if let valueScale {
                zero =
                    vertical
                    ? rect.y + rect.height - inset - valueScale.zero * (rect.height - 2 * inset)
                    : rect.x + inset + valueScale.zero * (rect.width - 2 * inset)
            } else {
                zero = .nan
            }

            for ri in p.marks {
                let row = rows[Int(ri)]
                let fill = colors.color(row)
                let skey = band + "|" + keyID(seriesFields.map { row[$0] ?? .null })
                let gi: Int
                if let existing = groupIndex[skey] {
                    gi = existing
                } else {
                    gi = groups.count
                    groupIndex[skey] = gi
                    groups.append(
                        Group(clip: clip, vertical: vertical, pane: paneIndex, pts: [], fill: fill))
                }
                let cross: Double
                if let crossScale {
                    cross =
                        vertical
                        ? pos.px(row[crossScale.axis.field] ?? .null)
                        : pos.py(row[crossScale.axis.field] ?? .null)
                } else {
                    cross = vertical ? rect.x + rect.width / 2 : rect.y + rect.height / 2
                }
                let value = valueScale.map { num(row[$0.axis.field]) } ?? 0
                var v0 = 0.0
                if stack && valueScale != nil {
                    let sk = StackKey(
                        band: band, c10: cross.isFinite ? Int(jsRoundLocal(cross * 10)) : Int.min)
                    var a = stacks[sk] ?? (0, 0)
                    v0 = value < 0 ? a.neg : a.pos
                    if value < 0 { a.neg += value } else { a.pos += value }
                    stacks[sk] = a
                }
                let toPx: (Scalar) -> Double = { vertical ? pos.py($0) : pos.px($0) }
                let at: Double
                if valueScale != nil {
                    at = toPx(.number(v0 + value))
                } else {
                    at = vertical ? rect.y + rect.height / 2 : rect.x + rect.width / 2
                }
                let base: Double
                if valueScale != nil {
                    base = v0 == 0 ? zero : toPx(.number(v0))
                } else {
                    base = at
                }
                let order = enc.path.map { orderValue(row[$0] ?? .null) } ?? cross
                let x = vertical ? cross : at
                let y = vertical ? at : cross
                if !x.isFinite || !y.isFinite { continue }
                groups[gi].pts.append(
                    Pt(ri: ri, row: row, x: x, y: y, base: base, order: order, pane: paneIndex))
            }
        }

        for g in groups {
            // A stable sort by order: Array.prototype.sort is stable
            let pts = g.pts.enumerated().sorted {
                $0.element.order != $1.element.order
                    ? $0.element.order < $1.element.order : $0.offset < $1.offset
            }.map(\.element)
            let sIndex = series.count
            var shapes: [Shape] = []
            if kind == .area && pts.count > 1 {
                var polygon: [Point] = []
                polygon.reserveCapacity(pts.count * 2)
                if g.vertical {
                    for pt in pts { polygon.append(Point(x: pt.x, y: pt.y)) }
                    for pt in pts.reversed() { polygon.append(Point(x: pt.x, y: pt.base)) }
                } else {
                    for pt in pts { polygon.append(Point(x: pt.x, y: pt.y)) }
                    for pt in pts.reversed() { polygon.append(Point(x: pt.base, y: pt.y)) }
                }
                shapes.append(
                    .path(
                        PathShape(
                            points: polygon, closed: true, fill: g.fill,
                            opacity: stack ? 0.32 : 0.12)))
            }
            if pts.count > 1 {
                shapes.append(
                    .path(
                        PathShape(
                            points: pts.map { Point(x: $0.x, y: $0.y) }, closed: false,
                            stroke: g.fill, strokeWidth: 2)))
            } else if let pt = pts.first {
                shapes.append(
                    .circle(
                        CircleShape(
                            cx: pt.x, cy: pt.y, r: 4, fill: g.fill, stroke: theme.surface,
                            strokeWidth: 2)))
            }
            // A series can cross panes: each run of points in one pane is its own batch.
            var ids: [Int] = []
            var current: Int?
            var currentPane = -1
            for pt in pts {
                if current == nil || pt.pane != currentPane {
                    if let current { dropIfEmpty(current) }
                    current = newBatch(.point, pane: pt.pane, series: sIndex, clip: g.clip)
                    currentPane = pt.pane
                }
                ids.append(nextID)
                addMark(
                    current!, bounds: Rect(x: pt.x - 4, y: pt.y - 4, width: 8, height: 8),
                    color: colors.color(pt.row), row: pt.ri, key: markKey(pt.row))
            }
            series.append(SceneSeries(pane: g.pane, clip: g.clip, shapes: shapes, marks: ids))

            // Label the last point of each series.
            if let last = pts.last {
                let labelString = labelText(last.row)
                if !labelString.isEmpty {
                    over.append(
                        text(labelString, last.x + 6, last.y, labelFont, theme.ink2, .left, .middle)
                    )
                }
            }
        }
    }

    func orderValue(_ v: Scalar) -> Double {
        switch v {
        case .number(let n): return n
        case .string(let text):
            let t = parseISOTime(text.string)
            return t.isNaN ? 0 : t
        default: return 0
        }
    }

    // MARK: Points

    /// Circle, square, shape and text: one glyph at the mark's position.
    mutating func buildPoints(_ colors: ColorScale) {
        let markType = enc.markType
        let sizeOf = SizeScale(
            enc.size, rows: rows, range: sizeRange(markType), fallback: defaultSize)
        let shapes = ShapeScale(enc.shape, rows: rows)

        for (paneIndex, p) in layout.panes.enumerated() {
            let pos = panePos(p)
            let rect = pos.rect
            let cell = pos.xs == nil && pos.ys == nil
            let n = p.marks.count
            let kind: MarkBatch.Kind
            switch markType {
            case .text: kind = .text
            case .square: kind = .rect
            case .circle: kind = .circle
            default: kind = .symbol
            }
            let outlined = (markType == .square && !cell) || markType == .circle
            let b = newBatch(
                kind, pane: paneIndex, clip: rect, outline: outlined ? theme.surface : nil,
                outlineWidth: outlined ? 1 : 0, font: markType == .text ? textFont : nil,
                ink: markType == .text ? theme.ink : nil)
            var i = 0
            for ri in p.marks {
                let row = rows[Int(ri)]
                let fill = colors.color(row)
                var x =
                    pos.xs != nil
                    ? pos.px(row[pos.xs!.axis.field] ?? .null) : rect.x + rect.width / 2
                var y =
                    pos.ys != nil
                    ? pos.py(row[pos.ys!.axis.field] ?? .null) : rect.y + rect.height / 2
                let k = i
                i += 1
                if !x.isFinite || !y.isFinite { continue }
                var bounds: Rect

                if markType == .text {
                    let font = textFont
                    var value = labelText(row)
                    if value.isEmpty { value = "Abc" }
                    let numeric = enc.label.contains {
                        if case .number? = row[$0] { return true }
                        return false
                    }
                    // Several marks in one cell stack as lines, like a crosstab with a split.
                    let lh = font.size + 6
                    if cell { y += (Double(k) - Double(n - 1) / 2) * lh }
                    let align: TextAlign = cell && numeric ? .right : .center
                    if align == .right { x = rect.x + rect.width - 12 }
                    let w = measure(value, font)
                    let shown = fit(value, rect.width - 8, font)
                    bounds = Rect(
                        x: align == .right ? x - w - 2 : x - w / 2 - 2, y: y - lh / 2,
                        width: w + 4, height: lh)
                    addMark(b, bounds: bounds, color: fill, row: ri, key: markKey(row))
                    batches[b].px.append(Float(x))
                    batches[b].py.append(Float(y))
                    batches[b].text.append(shown)
                    batches[b].align.append(align)
                } else if markType == .square && cell {
                    // Heat map cell: fills the pane, with the surface gap between neighbours.
                    bounds = insetRect(rect, gap / 2)
                    addMark(b, bounds: bounds, color: fill, row: ri, key: markKey(row))
                    appendRect(b, bounds)
                } else if markType == .square {
                    let side = sizeOf(row).squareRoot()
                    bounds = Rect(x: x - side / 2, y: y - side / 2, width: side, height: side)
                    addMark(b, bounds: bounds, color: fill, row: ri, key: markKey(row))
                    appendRect(b, bounds)
                } else if markType == .circle {
                    let r = max(2, (sizeOf(row) / Double.pi).squareRoot())
                    bounds = Rect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)
                    addMark(b, bounds: bounds, color: fill, row: ri, key: markKey(row))
                } else {
                    let symbol = shapes.shape(row)
                    let size = sizeOf(row)
                    let r = size.squareRoot() * 0.75
                    bounds = Rect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)
                    addMark(b, bounds: bounds, color: fill, row: ri, key: markKey(row))
                    batches[b].symbol.append(symbol)
                    batches[b].size.append(Float(size))
                }

                let labelString = markType != .text && !cell ? labelText(row) : ""
                if !labelString.isEmpty {
                    over.append(
                        text(
                            labelString, bounds.x + bounds.width + 4, y, labelFont, theme.ink2,
                            .left, .middle))
                }
            }
            dropIfEmpty(b)
        }
    }
}
