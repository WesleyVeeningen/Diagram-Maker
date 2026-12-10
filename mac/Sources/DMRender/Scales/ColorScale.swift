import DMCore
import DMSpec
import Foundation

// Colour, size and shape scales for the Marks card encodings. A port of src/render/color.ts.

struct ColorScale: Sendable {
    /// What colours a row. A discrete scale looks the member up; a continuous one maps the value.
    enum Mapping: Sendable {
        case none(String)
        case discrete(field: String, byValue: [Scalar: String], other: String)
        case continuous(field: String, ramp: ColorRamp, other: String)
    }

    var mapping: Mapping
    var legend: SceneLegend?

    func color(_ row: Row) -> String {
        switch mapping {
        case .none(let fallback): return fallback
        case .discrete(let field, let byValue, let other):
            return byValue[row[field] ?? .null] ?? other
        case .continuous(let field, let ramp, let other):
            if case .number(let v)? = row[field] { return ramp(v) }
            return other
        }
    }
}

/// Bars, lines and areas only put neighbours side by side; the rest put any two together.
func seriesCap(for markType: RenderMarkType, _ theme: ChartTheme) -> Int {
    switch markType {
    case .bar, .line, .area: return theme.seriesCap.adjacent
    default: return theme.seriesCap.allPairs
    }
}

/// Code-point order, not `localeCompare`: that follows the machine's locale
func compareText(_ a: String, _ b: String) -> Int {
    var ia = a.unicodeScalars.makeIterator()
    var ib = b.unicodeScalars.makeIterator()
    while true {
        let x = ia.next()
        let y = ib.next()
        switch (x, y) {
        case (nil, nil): return 0
        case (nil, _): return -1
        case (_, nil): return 1
        case (let x?, let y?):
            if x != y { return Int(x.value) - Int(y.value) }
        }
    }
}

private func scalarText(_ value: Scalar) -> String {
    switch value {
    case .string(let text): return text.string
    case .number(let n): return jsString(n)
    case .bool(let flag): return flag ? "true" : "false"
    case .null: return "null"
    }
}

private func compareScalars(_ a: Scalar, _ b: Scalar) -> Int {
    if a == b { return 0 }
    if case .null = a { return 1 }
    if case .null = b { return -1 }
    if case .number(let x) = a, case .number(let y) = b { return x < y ? -1 : (x > y ? 1 : 0) }
    return compareText(scalarText(a), scalarText(b))
}

func discreteDomain(_ rows: [Row], field: String, given: [Scalar]?) -> [Scalar] {
    if let given { return given }
    var seen = Set<Scalar>()
    var out: [Scalar] = []
    for row in rows {
        let v = row[field] ?? .null
        if seen.insert(v).inserted { out.append(v) }
    }
    // A stable sort, like Array.prototype.sort
    return out.enumerated().sorted {
        let c = compareScalars($0.element, $1.element)
        return c != 0 ? c < 0 : $0.offset < $1.offset
    }.map(\.element)
}

/// Discrete colour follows the entity: slots go to domain members in order, never cycled, and
/// past the cap everything else folds into "Other" (docs/design.md).
func colorScale(
    _ enc: ColorEncoding?, rows: [Row], markType: RenderMarkType, theme: ChartTheme,
    info: FieldInfo?
) -> ColorScale {
    let fallback = theme.categorical[0]
    guard let enc else { return ColorScale(mapping: .none(fallback)) }
    let title = info?.label ?? enc.field

    if enc.type == .discrete {
        let domain = discreteDomain(rows, field: enc.field, given: enc.domain)
        let cap = seriesCap(for: markType, theme)
        let folds = domain.count > cap
        let slots = folds ? cap - 1 : domain.count
        var byValue: [Scalar: String] = [:]
        for (i, v) in domain.enumerated() {
            // A repeated member keeps the slot of its last place, like `Map.set`
            byValue[v] = i < slots ? theme.categorical[i] : theme.other
        }
        var entries = domain.prefix(slots).map {
            LegendEntry(
                label: formatValue($0, info?.format), color: byValue[$0]!, value: $0, symbol: nil,
                size: nil)
        }
        if folds {
            entries.append(
                LegendEntry(
                    label: "Other", color: theme.other, value: .null, symbol: nil, size: nil))
        }
        return ColorScale(
            mapping: .discrete(field: enc.field, byValue: byValue, other: theme.other),
            legend: SceneLegend(title: title, kind: .categorical, entries: entries, stops: nil))
    }

    var lo = Double.infinity
    var hi = -Double.infinity
    for row in rows {
        if case .number(let v)? = row[enc.field] {
            lo = min(lo, v)
            hi = max(hi, v)
        }
    }
    if lo == .infinity {
        lo = 0
        hi = 1
    }
    let diverging = enc.scheme.map { $0 == .diverging } ?? (lo < 0 && hi > 0)
    let ramp: ColorRamp
    let legend: SceneLegend
    if diverging {
        var m = max(abs(lo), abs(hi))
        if m == 0 { m = 1 }
        let d = theme.diverging
        let stops = d.negative + [d.midpoint] + d.positive
        let n = d.negative.count
        let domain = stops.indices.map { i -> Double in
            i < n ? -m * (1 - Double(i) / Double(n)) : (m * Double(i - n)) / Double(n)
        }
        ramp = ColorRamp(domain: domain, range: stops)
        legend = SceneLegend(
            title: title, kind: .diverging,
            entries: [-m, 0, m].map {
                LegendEntry(
                    label: formatValue(.number($0), info?.format), color: ramp($0),
                    value: .number($0), symbol: nil, size: nil)
            }, stops: stops)
    } else {
        let colors = theme.mode == .dark ? Array(theme.sequential.reversed()) : theme.sequential
        var span = hi - lo
        if span == 0 { span = 1 }
        let domain = colors.indices.map { lo + (span * Double($0)) / Double(colors.count - 1) }
        ramp = ColorRamp(domain: domain, range: colors)
        legend = SceneLegend(
            title: title, kind: .sequential,
            entries: [lo, hi].map {
                LegendEntry(
                    label: formatValue(.number($0), info?.format), color: ramp($0),
                    value: .number($0), symbol: nil, size: nil)
            }, stops: colors)
    }
    return ColorScale(
        mapping: .continuous(field: enc.field, ramp: ramp, other: theme.other), legend: legend)
}

/// Our own glyph order. Filled shapes first; the open ones read as lighter.
let symbolOrder: [SymbolName] = [
    .circle, .square, .triangle, .diamond, .cross, .times, .star, .wye,
]

struct ShapeScale: Sendable {
    var domain: [Scalar]
    private var index: [Scalar: Int]
    private var field: String?

    init(_ enc: ShapeEncoding?, rows: [Row]) {
        guard let enc else {
            domain = []
            index = [:]
            field = nil
            return
        }
        domain = discreteDomain(rows, field: enc.field, given: enc.domain)
        index = [:]
        for (i, v) in domain.enumerated() { index[v] = i }
        field = enc.field
    }

    func shape(_ row: Row) -> SymbolName {
        guard let field else { return .circle }
        // Past eight members the glyphs repeat; the legend still tells them apart.
        return symbolOrder[(index[row[field] ?? .null] ?? 0) % symbolOrder.count]
    }

    func shape(of value: Scalar) -> SymbolName {
        guard field != nil else { return .circle }
        return symbolOrder[(index[value] ?? 0) % symbolOrder.count]
    }
}

/// Mark area in px². Continuous: area-proportional, so a value twice as big looks twice as big.
/// Discrete: ordered sizes, one step per member from the smallest to the largest.
struct SizeScale: Sendable {
    private enum Mapping: Sendable {
        case constant(Double)
        case discrete(
            field: String, single: Bool, byValue: [Scalar: Double], fallback: Double, middle: Double
        )
        case continuous(field: String, hi: Double, range: (Double, Double), fallback: Double)
    }

    private var mapping: Mapping

    init(_ enc: SizeEncoding?, rows: [Row], range: (Double, Double), fallback: Double) {
        guard let enc else {
            mapping = .constant(fallback)
            return
        }
        if enc.type == .discrete {
            let domain = discreteDomain(rows, field: enc.field, given: enc.domain)
            let step = domain.count > 1 ? (range.1 - range.0) / Double(domain.count - 1) : 0
            var byValue: [Scalar: Double] = [:]
            for (i, v) in domain.enumerated() { byValue[v] = range.0 + step * Double(i) }
            // One member alone sits in the middle of the range, not at its smallest
            mapping = .discrete(
                field: enc.field, single: domain.count == 1, byValue: byValue, fallback: fallback,
                middle: (range.0 + range.1) / 2)
            return
        }
        var hi = 0.0
        for row in rows {
            if case .number(let v)? = row[enc.field], abs(v) > hi { hi = abs(v) }
        }
        if hi == 0 { hi = 1 }
        mapping = .continuous(field: enc.field, hi: hi, range: range, fallback: fallback)
    }

    func callAsFunction(_ row: Row) -> Double {
        switch mapping {
        case .constant(let v): return v
        case .discrete(let field, let single, let byValue, let fallback, let middle):
            return single ? middle : (byValue[row[field] ?? .null] ?? fallback)
        case .continuous(let field, let hi, let range, let fallback):
            guard case .number(let v)? = row[field] else { return fallback }
            // scaleLinear().domain([0, hi]).range(range).clamp(true)
            let t = max(0, min(hi, abs(v))) / hi
            return range.0 * (1 - t) + range.1 * t
        }
    }
}
