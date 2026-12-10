import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

/// The marks and encodings, rule by rule: a port of src/render/scene.test.ts and color.test.ts,
/// plus the design rules the goldens only show by example (docs/design.md, Colour and Marks).
@Suite struct MarkBehaviourTests {
    static let size = Size(width: 640, height: 400)

    /// One mark, read out of its batch
    struct Mark {
        var key: MarkKey
        var row: Int
        var color: String
        var kind: MarkBatch.Kind
        var rect: Rect
        var radii: CornerRadii?
        var bounds: Rect
    }

    static func build(
        _ layout: PaneLayout, _ rows: [Row], _ encoding: RenderEncoding,
        theme: ChartTheme = .testing
    ) -> Scene {
        buildScene(
            layout: layout, rows: rows, encoding: encoding,
            options: BuildOptions(theme: theme, size: size))
    }

    static func build(_ id: String, theme: ChartTheme = .testing) throws -> Scene {
        let c = try #require(renderCases().first { $0.id == id })
        return build(c.layout, c.rows, c.encoding, theme: theme)
    }

    static func marks(_ scene: Scene) -> [Mark] {
        var out: [Mark] = []
        for batch in scene.marks {
            for i in 0..<batch.count {
                let painted =
                    batch.px.count > i
                    ? Rect(
                        x: Double(batch.px[i]), y: Double(batch.py[i]),
                        width: Double(batch.pw[i]), height: Double(batch.ph[i]))
                    : batch.bounds(at: i)
                out.append(
                    Mark(
                        key: batch.key[i], row: Int(batch.row[i]),
                        color: scene.palette[Int(batch.color[i])], kind: batch.kind,
                        rect: painted, radii: batch.radii.count > i ? batch.radii[i] : nil,
                        bounds: batch.bounds(at: i)))
            }
        }
        return out
    }

    static func texts(_ scene: Scene) -> [TextShape] {
        scene.over.compactMap { if case .text(let t) = $0 { t } else { nil } }
    }

    // MARK: Bars

    @Test func `stacked bar segments keep a 2 px surface gap and round only the data end`() throws {
        let scene = try Self.build("bar")
        let phones = Self.marks(scene).filter { $0.key.first == "Phones" }
        try #require(phones.count == 3)
        let (a, b, c) = (phones[0].rect, phones[1].rect, phones[2].rect)
        #expect(abs(b.x - (a.x + a.width) - 2) < 1e-4)
        #expect(abs(c.x - (b.x + b.width) - 2) < 1e-4)
        #expect(
            phones[0].radii == CornerRadii(topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0))
        #expect(
            phones[1].radii == CornerRadii(topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0))
        // A horizontal bar growing right: the right-hand corners, 4 px
        #expect(
            phones[2].radii == CornerRadii(topLeft: 0, topRight: 4, bottomRight: 4, bottomLeft: 0))
        // Thickness is capped at 24 px, whatever the slot
        #expect(a.height <= 24)
    }

    @Test func `a negative bar grows down from zero and rounds its bottom end`() throws {
        let scene = try Self.build("bar-nested")
        let all = Self.marks(scene)
        let paper = try #require(all.first { $0.key.contains("Paper") })
        let other = try #require(all.first { !$0.key.contains("Paper") })
        #expect(abs(paper.rect.y - (other.rect.y + other.rect.height)) < 1e-4)
        #expect(paper.radii == CornerRadii(topLeft: 0, topRight: 0, bottomRight: 4, bottomLeft: 4))
        #expect(Self.texts(scene).map(\.text).contains("−2.64k"))
    }

    @Test func `bars stay at most 24 px thick on a tall pane, as on the web`() {
        // Region × SUM(Sales) on a tall pane: four bands of 150 px, bars of 24 px
        let rows: [Row] = ["Central", "East", "South", "West"].enumerated().map {
            [
                "region": .string(JSString($0.element)),
                "sales": .number(Double($0.offset + 1) * 100),
            ]
        }
        let layout = assemble(rows, MockShelves(rows: ["region"], cols: [], x: .init("sales")))
        let scene = buildScene(
            layout: layout, rows: rows, encoding: RenderEncoding(markType: .bar),
            options: BuildOptions(theme: .testing, size: Size(width: 640, height: 700)))
        for mark in Self.marks(scene) { #expect(mark.rect.height == 24) }
    }

    // MARK: Colour

    @Test func `discrete slots follow domain order and fold past the cap into Other`() {
        let rows: [Row] = (0..<12).map {
            ["k": .string(JSString(String(format: "s%02d", $0))), "v": .number(Double($0 + 1))]
        }
        let enc = RenderEncoding(
            markType: .circle, color: ColorEncoding(field: "k", type: .discrete))
        let layout = assemble(
            rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v")))
        let scene = Self.build(layout, rows, enc)
        // Circles put any two series side by side: 3 slots, the third being Other
        let byRow = Dictionary(
            Self.marks(scene).map { ($0.row, $0.color) }, uniquingKeysWith: { a, _ in a })
        #expect([byRow[0], byRow[1], byRow[2], byRow[3]] == ["#c01", "#c02", "#888", "#888"])
        #expect(scene.legends[0].entries.map(\.label) == ["s00", "s01", "Other"])

        var barEnc = enc
        barEnc.markType = .bar
        let bars = Self.build(
            assemble(rows, MockShelves(rows: ["k"], cols: [], x: .init("v"))), rows, barEnc)
        #expect(Set(Self.marks(bars).map(\.color)).count == 8)
    }

    @Test func `an entity keeps its colour when a filter removes others`() throws {
        let c = try #require(renderCases().first { $0.id == "bar" })
        let without = c.rows.filter { $0["segment"] != "Consumer" }
        let layout = assemble(
            without,
            MockShelves(rows: ["sub_category"], cols: [], x: .init("sales", stack: true)))
        let full = Self.build(c.layout, c.rows, c.encoding)
        let filtered = Self.build(layout, without, c.encoding)
        func color(_ s: Scene, _ segment: Scalar) -> String? {
            Self.marks(s).first { $0.key.contains(segment) }?.color
        }
        #expect(color(filtered, "Corporate") == color(full, "Corporate"))
        #expect(color(filtered, "Home Office") == color(full, "Home Office"))
        #expect(color(full, "Corporate") != color(full, "Consumer"))
    }

    static func continuous(_ values: [Double], theme: ChartTheme) -> Scene {
        let rows: [Row] = values.enumerated().map {
            ["k": .string(JSString("k\($0.offset)")), "v": .number($0.element)]
        }
        let layout = assemble(
            rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v")))
        return build(
            layout, rows,
            RenderEncoding(markType: .circle, color: ColorEncoding(field: "v", type: .continuous)),
            theme: theme)
    }

    @Test func `continuous colour runs the sequential ramp, reversed in dark mode`() {
        let light = Self.continuous([1, 5, 10], theme: .light)
        let dark = Self.continuous([1, 5, 10], theme: .dark)
        #expect(light.legends[0].kind == .sequential)
        #expect(light.legends[0].stops == ChartTheme.light.sequential)
        #expect(dark.legends[0].stops == Array(ChartTheme.dark.sequential.reversed()))
        // The smallest value takes the first stop
        let first = Self.marks(light).first { $0.row == 0 }?.color
        #expect(first.flatMap { CSSColor($0) } == CSSColor(ChartTheme.light.sequential[0]))
    }

    @Test func `continuous colour diverges around zero when the values cross it`() {
        let scene = Self.continuous([-5, 1, 4], theme: .light)
        let d = ChartTheme.light.diverging
        #expect(scene.legends[0].kind == .diverging)
        #expect(scene.legends[0].stops == d.negative + [d.midpoint] + d.positive)
        #expect(scene.legends[0].entries.map(\.value) == [-5, 0, 5])
    }

    @Test(arguments: ["light", "dark"])
    func `text never takes a series colour`(mode: String) throws {
        let theme: ChartTheme = mode == "light" ? .light : .dark
        let series = Set(theme.categorical + [theme.other])
        for c in renderCases() {
            let scene = Self.build(c.layout, c.rows, c.encoding, theme: theme)
            for t in Self.texts(scene) {
                #expect(!series.contains(t.fill), "\(c.id): \"\(t.text)\" is \(t.fill)")
            }
            for batch in scene.marks where batch.kind == .text {
                #expect(
                    !series.contains(batch.ink ?? ""), "\(c.id): text marks are \(batch.ink ?? "")")
            }
            for legend in scene.legends where legend.kind == .categorical {
                // The swatch carries the colour; the entry label is ink in the legend view
                #expect(legend.entries.allSatisfy { !$0.label.isEmpty })
            }
        }
    }

    // MARK: Size, shape, label, detail, path, tooltip

    @Test func `a discrete Size field gets ordered sizes and a size legend`() {
        let rows: [Row] = ["b", "a", "c"].enumerated().map {
            ["k": .string(JSString($0.element)), "v": .number(Double($0.offset + 1))]
        }
        let layout = assemble(
            rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v")))
        let scene = Self.build(
            layout, rows,
            RenderEncoding(markType: .circle, size: SizeEncoding(field: "k", type: .discrete)))
        func radius(_ k: Scalar) -> Double {
            Self.marks(scene).first { rows[$0.row]["k"] == k }!.bounds.width / 2
        }
        #expect(radius("a") < radius("b"))
        #expect(radius("b") < radius("c"))
        let legend = scene.legends.first { $0.kind == .size }
        #expect(legend?.entries.map(\.label) == ["a", "b", "c"])
        #expect((legend?.entries[0].size ?? 0) < (legend?.entries[2].size ?? 0))
    }

    @Test func `a continuous Size field shows its smallest, middle and largest value`() {
        let rows: [Row] = [10, 20, 50].enumerated().map {
            ["k": .string(JSString("k\($0.offset)")), "v": .number(Double($0.element))]
        }
        let layout = assemble(
            rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v")))
        let enc = RenderEncoding(markType: .square, size: SizeEncoding(field: "v"))
        let scene = Self.build(layout, rows, enc)
        let legend = scene.legends.first { $0.kind == .size }
        #expect(legend?.entries.map(\.value) == [10, 30, 50])
        #expect(legend?.entries.allSatisfy { $0.symbol == .square } == true)
        var bars = enc
        bars.markType = .bar
        #expect(!Self.build(layout, rows, bars).legends.contains { $0.kind == .size })
    }

    @Test func `colour and shape on one field make one legend with both`() throws {
        let scene = try Self.build("shape")
        #expect(scene.legends.count == 1)
        #expect(scene.legends[0].entries.map(\.symbol) == [.circle, .square, .triangle])
        #expect(scene.legends[0].field == "category")
    }

    @Test func `stacked segments are labelled inside when the label fits`() {
        let rows: [Row] = [
            ["k": "A", "s": "x", "v": 40], ["k": "A", "s": "y", "v": 60],
            ["k": "B", "s": "x", "v": 30], ["k": "B", "s": "y", "v": 1],
        ]
        let scene = Self.build(
            assemble(rows, MockShelves(rows: ["k"], cols: [], x: .init("v", stack: true))), rows,
            RenderEncoding(
                markType: .bar, color: ColorEncoding(field: "s", type: .discrete), label: ["v"],
                stack: true))
        let labels = Self.texts(scene).filter { $0.align == .center && $0.baseline == .middle }
        for value in ["40", "60", "30"] {
            let label = labels.first { $0.text == value }
            let mark = Self.marks(scene).first { rows[$0.row]["v"] == .number(Double(value)!) }
            #expect(label != nil && mark != nil)
            if let label, let box = mark?.rect {
                #expect(label.x > box.x && label.x < box.x + box.width)
            }
        }
        #expect(!labels.contains { $0.text == "1" })
    }

    @Test func `Detail splits marks: two in one text cell stack 18 px apart`() {
        let rows: [Row] = [["r": "a", "c": "x", "s": "one"], ["r": "a", "c": "x", "s": "two"]]
        let scene = Self.build(
            assemble(rows, MockShelves(rows: ["r"], cols: ["c"])), rows,
            RenderEncoding(markType: .text, label: ["s"], detail: ["s"]))
        let marks = scene.marks.flatMap { b in (0..<b.count).map { (b.px[$0], b.py[$0], b.key[$0]) }
        }
        #expect(marks.count == 2)
        #expect(marks[1].1 - marks[0].1 == 18)
        #expect(marks[0].0 == marks[1].0)
        // Detail is part of the key, so the two marks are told apart
        #expect(marks[0].2 != marks[1].2)
    }

    @Test func `Path orders a line's points instead of x`() throws {
        let rows: [Row] = [
            ["x": 1, "y": 1, "o": 3], ["x": 2, "y": 2, "o": 1], ["x": 3, "y": 1, "o": 2],
        ]
        let layout = assemble(
            rows, MockShelves(rows: [], cols: [], x: .init("x"), y: .init("y")))
        func xs(_ enc: RenderEncoding) throws -> [Double] {
            let scene = Self.build(layout, rows, enc)
            let series = try #require(scene.series.first)
            for case .path(let p) in series.shapes where p.stroke != nil {
                return p.points.map(\.x)
            }
            Issue.record("no line path")
            return []
        }
        let byX = try xs(RenderEncoding(markType: .line))
        let byPath = try xs(RenderEncoding(markType: .line, path: "o"))
        #expect(byX == byX.sorted())
        // o: the second row first, then the third, then the first
        #expect(byPath == [byX[1], byX[2], byX[0]])
    }

    @Test func `Tooltip fields join the tooltip after the encoded ones`() throws {
        let c = try #require(renderCases().first { $0.id == "bar" })
        var enc = c.encoding
        let rows = c.rows.map { r -> Row in
            var r = r
            r["quantity"] = 7
            return r
        }
        enc.tooltip = ["quantity"]
        let scene = Self.build(c.layout, rows, enc)
        let tip = scene.tooltip(for: scene.markRefs[1])
        #expect(tip.title == "Phones · Corporate")
        #expect(tip.rows.map(\.label) == ["Sales", "Quantity"])
        #expect(tip.rows.last?.value == "7")
        #expect(scene.key(of: scene.markRefs[1]) == ["Phones", "Corporate"])
    }

    @Test func `discrete domains sort by code point, nulls last, numbers numeric`() {
        func domain(_ values: [Scalar]) -> [Scalar] {
            let rows = values.map { ["v": $0, "n": 1] as Row }
            let scene = Self.build(
                assemble(rows, MockShelves(rows: ["v"], cols: [], x: .init("n"))), rows,
                RenderEncoding(markType: .bar, color: ColorEncoding(field: "v", type: .discrete)))
            return scene.legends[0].entries.map(\.value)
        }
        #expect(
            domain(["Zürich", "apple", "é", "f", "Berlin", "東京"])
                == ["Berlin", "Zürich", "apple", "f", "é", "東京"])
        #expect(domain(["😀", "～"]) == ["～", "😀"])
    }

    @Test func `small multiples lay out one pane per header pair`() throws {
        let c = try #require(renderCases().first { $0.id == "small-multiples" })
        let scene = Self.build(c.layout, c.rows, c.encoding)
        #expect(scene.panes.count == c.layout.panes.count)
        #expect(scene.panes.count > 1)
        #expect(scene.markCount == c.rows.count)
    }
}
