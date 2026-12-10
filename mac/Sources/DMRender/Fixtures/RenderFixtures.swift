import DMCore
import DMSpec
import Foundation

// Hand-written view fixtures: mock query results and pane layouts in the shape the compiler
// emits, one per mark type. A port of src/render/fixtures.ts, so the renderer is built and
// tested without waiting for the compiler. Deterministic: seeded random.

public struct RenderCase: Sendable {
    public var id: String
    public var title: String
    public var layout: PaneLayout
    public var rows: [Row]
    public var encoding: RenderEncoding
}

/// mulberry32: small, fast, seedable. `Math.imul` is a wrapping 32-bit multiply.
struct Mulberry32 {
    private var a: UInt32

    init(seed: UInt32) { a = seed }

    mutating func next() -> Double {
        a = a &+ 0x6d2b_79f5
        var t = a
        t = (t ^ (t >> 15)) &* (t | 1)
        t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
        return Double(t ^ (t >> 14)) / 4_294_967_296
    }
}

private func text(_ s: String) -> Scalar { .string(JSString(s)) }
private func num(_ n: Double) -> Scalar { .number(n) }

private let segments = ["Consumer", "Corporate", "Home Office"]
private let regions = ["Central", "East", "South", "West"]
private let categories: [(String, [String])] = [
    ("Furniture", ["Bookcases", "Chairs", "Furnishings", "Tables"]),
    (
        "Office Supplies",
        ["Appliances", "Art", "Binders", "Envelopes", "Labels", "Paper", "Storage"]
    ),
    ("Technology", ["Accessories", "Copiers", "Machines", "Phones"]),
]
private let subcategories = categories.flatMap(\.1)

private func categoryOf(_ sub: String) -> String {
    categories.first { $0.1.contains(sub) }!.0
}

private let fixtureFields: [String: FieldInfo] = [
    "sales": FieldInfo(label: "Sales", format: .currency),
    "profit": FieldInfo(label: "Profit", format: .currency),
    "discount": FieldInfo(label: "Discount", format: .percent),
    "quantity": FieldInfo(label: "Quantity", format: .number),
    "segment": FieldInfo(label: "Segment"),
    "region": FieldInfo(label: "Region"),
    "category": FieldInfo(label: "Category"),
    "sub_category": FieldInfo(label: "Sub-Category"),
    "customer": FieldInfo(label: "Customer"),
    "month": FieldInfo(label: "Month of Order Date", format: .month),
    "year": FieldInfo(label: "Year of Order Date", format: .d3("d")),
]

// MARK: A tiny assembler: rows and shelf fields to a PaneLayout

public struct MockShelves: Sendable {
    public struct Axis: Sendable {
        public var field: String
        public var time = false
        public var stack = false
        public var zero = true

        public init(_ field: String, time: Bool = false, stack: Bool = false, zero: Bool = true) {
            self.field = field
            self.time = time
            self.stack = stack
            self.zero = zero
        }
    }

    public var rows: [String]
    public var cols: [String]
    /// Member order per discrete field; defaults to sorted
    public var order: [String: [Scalar]]
    public var x: Axis?
    public var y: Axis?

    public init(
        rows: [String], cols: [String], order: [String: [Scalar]] = [:], x: Axis? = nil,
        y: Axis? = nil
    ) {
        self.rows = rows
        self.cols = cols
        self.order = order
        self.x = x
        self.y = y
    }
}

/// Orders by the given member list, or by value
private func sortsBefore(_ a: Scalar, _ b: Scalar, order: [Scalar]?) -> Bool {
    if let order {
        let ia = order.firstIndex(of: a) ?? order.count
        let ib = order.firstIndex(of: b) ?? order.count
        return ia < ib
    }
    switch (a, b) {
    case (.number(let x), .number(let y)): return x < y
    default: return compareText(plain(a), plain(b)) < 0
    }
}

/// `String(v)`
private func plain(_ v: Scalar?) -> String {
    switch v {
    case .string(let s)?: return s.string
    case .number(let n)?: return jsString(n)
    case .bool(let b)?: return b ? "true" : "false"
    default: return "null"
    }
}

private func headerTree(_ rows: [Row], _ fields: [String], _ order: [String: [Scalar]])
    -> [HeaderNode]
{
    guard let f = fields.first else { return [] }
    let rest = Array(fields.dropFirst())
    var groups: [Scalar: [Row]] = [:]
    var keys: [Scalar] = []
    for r in rows {
        let v = r[f] ?? .null
        if groups[v] == nil { keys.append(v) }
        groups[v, default: []].append(r)
    }
    // Array.prototype.sort is stable, and so is this
    let sorted = keys.enumerated().sorted { l, r in
        let before = sortsBefore(l.element, r.element, order: order[f])
        let after = sortsBefore(r.element, l.element, order: order[f])
        return before || (!after && l.offset < r.offset)
    }.map(\.element)
    return sorted.map { v in
        HeaderNode(field: f, value: v, children: headerTree(groups[v]!, rest, order))
    }
}

private func leafPaths(_ nodes: [HeaderNode], _ prefix: [Scalar] = []) -> [[Scalar]] {
    nodes.flatMap { n -> [[Scalar]] in
        n.children.isEmpty
            ? [prefix + [n.value]] : leafPaths(n.children, prefix + [n.value])
    }
}

public func assemble(_ rows: [Row], _ s: MockShelves) -> PaneLayout {
    let rowHeaders = headerTree(rows, s.rows, s.order)
    let colHeaders = headerTree(rows, s.cols, s.order)
    var rowIndex: [[Scalar]: Int] = [:]
    for (i, k) in leafPaths(rowHeaders).enumerated() where rowIndex[k] == nil { rowIndex[k] = i }
    var colIndex: [[Scalar]: Int] = [:]
    for (i, k) in leafPaths(colHeaders).enumerated() where colIndex[k] == nil { colIndex[k] = i }
    var axes: [Axis] = []

    func axisFor(_ spec: MockShelves.Axis?, _ orientation: Axis.Orientation) -> String? {
        guard let spec else { return nil }
        let id = "\(orientation.rawValue):\(spec.field)"
        let shared: Axis.SharedBy = orientation == .x ? .column : .row
        if spec.time {
            let ts = rows.map { plain($0[spec.field]) }.sorted { compareText($0, $1) < 0 }
            axes.append(
                Axis(
                    id: id, field: spec.field, orientation: orientation,
                    domain: .dates(ts.first ?? "", ts.last ?? ""), sharedBy: shared))
            return id
        }
        var lo = Double.infinity
        var hi = -Double.infinity
        // Stacked marks need the stacked extent, per pane and stack position.
        var sums: [String: (pos: Double, neg: Double)] = [:]
        for r in rows {
            var v = 0.0
            if case .number(let n)? = r[spec.field] { v = n }
            if spec.stack {
                let other = orientation == .x ? s.y?.field : s.x?.field
                let k =
                    keyID((s.rows + s.cols).map { r[$0] ?? .null })
                    + (other.map { plain(r[$0]) } ?? "")
                var acc = sums[k] ?? (0, 0)
                if v < 0 { acc.neg += v } else { acc.pos += v }
                sums[k] = acc
                lo = min(lo, acc.neg)
                hi = max(hi, acc.pos)
            } else {
                lo = min(lo, v)
                hi = max(hi, v)
            }
        }
        if spec.zero {
            lo = min(0, lo)
            hi = max(0, hi)
        }
        axes.append(
            Axis(
                id: id, field: spec.field, orientation: orientation, domain: .numbers(lo, hi),
                sharedBy: shared))
        return id
    }
    let xAxis = axisFor(s.x, .x)
    let yAxis = axisFor(s.y, .y)

    var buckets: [Int: [UInt32]] = [:]
    let nCols = max(1, colIndex.count)
    for (i, r) in rows.enumerated() {
        let ri = s.rows.isEmpty ? 0 : rowIndex[s.rows.map { r[$0] ?? .null }]!
        let ci = s.cols.isEmpty ? 0 : colIndex[s.cols.map { r[$0] ?? .null }]!
        buckets[ri * nCols + ci, default: []].append(UInt32(i))
    }
    let nRows = max(1, rowIndex.count)
    var panes: [Pane] = []
    for row in 0..<nRows {
        for col in 0..<nCols {
            panes.append(
                Pane(
                    row: row, col: col, marks: buckets[row * nCols + col] ?? [], xAxis: xAxis,
                    yAxis: yAxis, layer: 0))
        }
    }
    return PaneLayout(rowHeaders: rowHeaders, colHeaders: colHeaders, panes: panes, axes: axes)
}

// MARK: The cases

private func months(_ n: Int, from: (year: Int, month: Int) = (2025, 1)) -> [String] {
    (0..<n).map { i in
        let index = from.year * 12 + (from.month - 1) + i
        let y = index / 12
        let m = index % 12 + 1
        return String(format: "%04d-%02d-01", y, m)
    }
}

private func round(_ v: Double, step: Double = 1) -> Double { jsRound(v / step) * step }

/// Horizontal stacked bars: Rows Sub-Category, Columns SUM(Sales), Color Segment
private func barCase() -> RenderCase {
    var r = Mulberry32(seed: 1)
    let subs = [
        "Phones", "Chairs", "Storage", "Tables", "Binders", "Machines", "Accessories", "Copiers",
        "Bookcases", "Appliances",
    ]
    var rows: [Row] = []
    for (i, sub) in subs.enumerated() {
        let total = 330_000 - Double(i) * 26_000 + r.next() * 8000
        let a = 0.5 + r.next() * 0.06
        let b = 0.3 + r.next() * 0.04
        let shares = [a, b, 1 - a - b]
        for (j, seg) in segments.enumerated() {
            rows.append([
                "sub_category": text(sub), "segment": text(seg),
                "sales": num(round(total * shares[j])),
            ])
        }
    }
    return RenderCase(
        id: "bar", title: "Bar: sales by sub-category, stacked by segment",
        layout: assemble(
            rows,
            MockShelves(
                rows: ["sub_category"], cols: [], order: ["sub_category": subs.map(text)],
                x: .init("sales", stack: true))),
        rows: rows,
        encoding: RenderEncoding(
            markType: .bar,
            color: ColorEncoding(field: "segment", type: .discrete, domain: segments.map(text)),
            fields: fixtureFields))
}

/// Vertical bars under nested column headers: Columns Category / Sub-Category, Rows SUM(Profit)
private func nestedBarCase() -> RenderCase {
    var r = Mulberry32(seed: 2)
    let rows: [Row] = subcategories.map { sub in
        [
            "category": text(categoryOf(sub)), "sub_category": text(sub),
            "profit": num(round((r.next() - 0.18) * 40_000, step: 10)),
        ]
    }
    var fields = fixtureFields
    fields["profit"] = FieldInfo(label: "Profit", format: .compact)
    return RenderCase(
        id: "bar-nested", title: "Bar: profit by category / sub-category, nested column headers",
        layout: assemble(
            rows, MockShelves(rows: [], cols: ["category", "sub_category"], y: .init("profit"))),
        rows: rows,
        encoding: RenderEncoding(markType: .bar, label: ["profit"], stack: false, fields: fields))
}

private func trend(_ seg: Int, _ i: Int, _ r: inout Mulberry32) -> Double {
    let s = Double(seg)
    let n = Double(i)
    let base = (14_000 + s * -4200) * (1 + n * 0.03) * (1 + 0.25 * sin((n + s) / 1.9))
    return round(base * (0.9 + r.next() * 0.2))
}

/// Lines: Columns MONTH(Order Date) continuous, Rows SUM(Sales), Color Segment
private func lineCase() -> RenderCase {
    var r = Mulberry32(seed: 3)
    let ms = months(24)
    var rows: [Row] = []
    for (s, segment) in segments.enumerated() {
        for (i, month) in ms.enumerated() {
            rows.append([
                "month": text(month), "segment": text(segment), "sales": num(trend(s, i, &r)),
            ])
        }
    }
    return RenderCase(
        id: "line", title: "Line: monthly sales by segment",
        layout: assemble(
            rows,
            MockShelves(rows: [], cols: [], x: .init("month", time: true), y: .init("sales"))),
        rows: rows,
        encoding: RenderEncoding(
            markType: .line,
            color: ColorEncoding(field: "segment", type: .discrete, domain: segments.map(text)),
            fields: fixtureFields))
}

/// Lines across panes: Year (discrete) and Region rows
private func lineDiscreteCase() -> RenderCase {
    var r = Mulberry32(seed: 4)
    let ms = months(12, from: (2026, 1)).map { String($0.prefix(7)) }
    var rows: [Row] = []
    for (s, region) in regions.prefix(2).enumerated() {
        for (i, month) in ms.enumerated() {
            rows.append([
                "region": text(region), "month": text(month), "sales": num(trend(s, i, &r)),
            ])
        }
    }
    var fields = fixtureFields
    fields["month"] = FieldInfo(label: "Month", format: .time("%b"))
    return RenderCase(
        id: "line-discrete", title: "Line: discrete months, the line runs across panes",
        layout: assemble(
            rows, MockShelves(rows: ["region"], cols: ["month"], y: .init("sales"))),
        rows: rows, encoding: RenderEncoding(markType: .line, fields: fields))
}

/// Stacked area: Columns MONTH continuous, Rows SUM(Sales), Color Segment
private func areaCase() -> RenderCase {
    var r = Mulberry32(seed: 5)
    let ms = months(18)
    var rows: [Row] = []
    for (s, segment) in segments.enumerated() {
        for (i, month) in ms.enumerated() {
            rows.append([
                "month": text(month), "segment": text(segment), "sales": num(trend(s, i, &r)),
            ])
        }
    }
    return RenderCase(
        id: "area", title: "Area: monthly sales, stacked by segment",
        layout: assemble(
            rows,
            MockShelves(
                rows: [], cols: [], x: .init("month", time: true),
                y: .init("sales", stack: true))),
        rows: rows,
        encoding: RenderEncoding(
            markType: .area,
            color: ColorEncoding(field: "segment", type: .discrete, domain: segments.map(text)),
            fields: fixtureFields))
}

/// Scatter: Columns SUM(Sales), Rows SUM(Profit), Detail Customer, Color Segment
private func circleCase(_ n: Int = 300, id: String = "circle") -> RenderCase {
    var r = Mulberry32(seed: 6)
    var rows: [Row] = []
    rows.reserveCapacity(n)
    for i in 0..<n {
        let sales = round(200 + pow(r.next(), 2) * 12_000)
        let margin = (r.next() - 0.25) * 0.5
        let segment = segments[Int((r.next() * 3).rounded(.down))]
        let profit = round(sales * margin + (r.next() - 0.5) * 600)
        let number = String(i + 1)
        rows.append([
            "customer": text(
                "Customer " + String(repeating: "0", count: max(0, 5 - number.count)) + number),
            "segment": text(segment), "sales": num(sales), "profit": num(profit),
        ])
    }
    return RenderCase(
        id: id,
        title: id == "circle"
            ? "Circle: sales against profit per customer" : "Circle: \(n) marks",
        layout: assemble(
            rows,
            MockShelves(
                rows: [], cols: [], x: .init("sales", zero: false),
                y: .init("profit", zero: false))),
        rows: rows,
        encoding: RenderEncoding(
            markType: .circle,
            color: ColorEncoding(field: "segment", type: .discrete, domain: segments.map(text)),
            detail: ["customer"], fields: fixtureFields))
}

/// Heat map: Rows Sub-Category, Columns Region, Color SUM(Profit) diverging, Square
private func squareCase() -> RenderCase {
    var r = Mulberry32(seed: 7)
    var rows: [Row] = []
    for sub in subcategories.prefix(12) {
        for region in regions {
            rows.append([
                "sub_category": text(sub), "region": text(region),
                "profit": num(round((r.next() - 0.35) * 18_000, step: 10)),
            ])
        }
    }
    return RenderCase(
        id: "square", title: "Square: profit by sub-category and region (heat map)",
        layout: assemble(rows, MockShelves(rows: ["sub_category"], cols: ["region"])),
        rows: rows,
        encoding: RenderEncoding(
            markType: .square, color: ColorEncoding(field: "profit", type: .continuous),
            fields: fixtureFields))
}

/// Crosstab: Rows Category / Sub-Category, Columns YEAR (discrete), Label SUM(Sales)
private func textCase() -> RenderCase {
    var r = Mulberry32(seed: 8)
    let years = [2023.0, 2024, 2025, 2026]
    let subs = categories[0].1 + categories[2].1
    var rows: [Row] = []
    for sub in subs {
        for year in years {
            rows.append([
                "category": text(categoryOf(sub)), "sub_category": text(sub), "year": num(year),
                "sales": num(round(20_000 + r.next() * 90_000)),
            ])
        }
    }
    return RenderCase(
        id: "text", title: "Text table: sales by category / sub-category and year",
        layout: assemble(
            rows, MockShelves(rows: ["category", "sub_category"], cols: ["year"])),
        rows: rows,
        encoding: RenderEncoding(markType: .text, label: ["sales"], fields: fixtureFields))
}

/// Shapes: Columns AVG(Discount), Rows SUM(Profit), Shape and Color Category
private func shapeCase() -> RenderCase {
    var r = Mulberry32(seed: 9)
    var rows: [Row] = []
    for sub in subcategories {
        for region in regions {
            let discount = jsRound(r.next() * 40) / 100
            let profit = round((0.3 - r.next() * 0.8) * 12_000 + 2000)
            rows.append([
                "category": text(categoryOf(sub)), "sub_category": text(sub),
                "region": text(region), "discount": num(discount), "profit": num(profit),
            ])
        }
    }
    return RenderCase(
        id: "shape", title: "Shape: discount against profit, shape and colour by category",
        layout: assemble(
            rows,
            MockShelves(
                rows: [], cols: [], x: .init("discount", zero: false),
                y: .init("profit", zero: false))),
        rows: rows,
        encoding: RenderEncoding(
            markType: .shape, color: ColorEncoding(field: "category", type: .discrete),
            shape: ShapeEncoding(field: "category"), detail: ["sub_category", "region"],
            fields: fixtureFields))
}

/// Small multiples (vizql.md Ex 7): Columns Region × SUM(Sales), Rows Segment / Category
private func smallMultiplesCase() -> RenderCase {
    var r = Mulberry32(seed: 10)
    var rows: [Row] = []
    for segment in segments {
        for (category, _) in categories {
            for region in regions {
                rows.append([
                    "segment": text(segment), "category": text(category), "region": text(region),
                    "sales": num(round(20_000 + r.next() * 160_000)),
                ])
            }
        }
    }
    return RenderCase(
        id: "small-multiples", title: "Small multiples: Region × Sales by Segment / Category",
        layout: assemble(
            rows,
            MockShelves(rows: ["segment", "category"], cols: ["region"], x: .init("sales"))),
        rows: rows, encoding: RenderEncoding(markType: .bar, fields: fixtureFields))
}

public let perfMarkCount = 10_000

public func renderCases() -> [RenderCase] {
    [
        barCase(), nestedBarCase(), lineCase(), lineDiscreteCase(), areaCase(), circleCase(),
        squareCase(), textCase(), shapeCase(), smallMultiplesCase(),
    ]
}

/// Scatter with `n` marks
public func perfCase(_ n: Int = perfMarkCount) -> RenderCase { circleCase(n, id: "perf") }

/// `n` vertical bars in one pane: the budget case (build plus draw in under 50 ms)
public func barPerfCase(_ n: Int = perfMarkCount) -> RenderCase {
    var r = Mulberry32(seed: 11)
    var rows: [Row] = []
    rows.reserveCapacity(n)
    for i in 0..<n {
        rows.append([
            "id": num(Double(i)), "segment": text(segments[i % 3]),
            "sales": num(round(500 + r.next() * 9_000)),
        ])
    }
    // One pane, a numeric position axis and a value axis: every bar is a mark in that pane.
    let layout = assemble(
        rows,
        MockShelves(rows: [], cols: [], x: .init("id", zero: false), y: .init("sales")))
    return RenderCase(
        id: "bar-perf", title: "Bar: \(n) marks", layout: layout, rows: rows,
        encoding: RenderEncoding(
            markType: .bar,
            color: ColorEncoding(field: "segment", type: .discrete, domain: segments.map(text)),
            stack: false, fields: fixtureFields))
}
