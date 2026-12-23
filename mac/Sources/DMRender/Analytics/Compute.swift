import DMCompiler
import DMCore
import DMSpec
import Foundation

// What each analytics item shows, in data units (port of src/render/analytics/compute.ts): step
// 10 of the order of operations, on the marks left after table calc filters
// (filters-analytics.md §1, §4). Pure; drawing is Draw.swift. Totals and other total rows never
// count as marks here.
//
// Scope (§4.4): Table is one value over every pane on the item's axis, drawn across all of them.
// Pane is one value per pane. Cell is one value per position along the pane's other axis (one
// bar's stack, say), or the whole pane when that axis is discrete.

private let day = 86_400_000.0

public let computationLabels: [Computation: String] = [
    .total: "Total", .sum: "Sum", .min: "Minimum", .max: "Maximum", .avg: "Average",
    .median: "Median",
]

public let trendModelLabels: [TrendModelType: String] = [
    .linear: "Linear", .logarithmic: "Logarithmic", .exponential: "Exponential", .power: "Power",
    .polynomial: "Polynomial",
]

public struct RefLine: Hashable, Sendable {
    public var value: Double
    /// The label drawn on the line, if the item asks for one
    public var text: String?
}

public struct RefFill: Hashable, Sendable {
    public var from: Double
    public var to: Double
    /// 0...1: how strong the shade is relative to the item's darkest region
    public var shade: Double
}

/// The kinds of item drawn against one axis
public enum ReferenceKind: String, Hashable, Sendable {
    case referenceLine, referenceBand, distributionBand
}

public struct ReferenceGroup: Hashable, Sendable {
    public var item: Id
    public var kind: ReferenceKind
    public var axis: Axis
    /// Panes it is drawn in. Table scope: every pane on the axis.
    public var panes: [Int]
    /// Cell scope: the marks (row indices) whose extent the lines span
    public var cell: [Int]?
    public var lines: [RefLine]
    public var fills: [RefFill]
    public var values: [Double]
    public var tooltip: Tooltip
}

public struct TrendGroup: Hashable, Sendable {
    public var item: Id
    public var confidenceBands: Bool
    public var pane: Int
    public var xAxis: Axis
    public var yAxis: Axis
    /// Row indices fitted. Their mark colour colours the line when there is one per colour.
    public var marks: [Int]
    public var perColor: Bool
    /// x is a time axis: the fit is in days since 1970-01-01
    public var time: Bool
    public var fit: TrendFit
    public var tooltip: Tooltip
}

public enum AnalyticsGroup: Hashable, Sendable {
    case reference(ReferenceGroup)
    case trend(TrendGroup)
}

public struct AnalyticsResult: Hashable, Sendable {
    public var groups: [AnalyticsGroup]
    /// Items that can't be drawn on this view, and why
    public var warnings: [String]

    public init(groups: [AnalyticsGroup] = [], warnings: [String] = []) {
        self.groups = groups
        self.warnings = warnings
    }
}

/// A parameter's value as a number for a reference line: a number, or a date as ms since the
/// epoch
public typealias ParameterValue = @Sendable (Parameter) -> Double?

public func defaultParameterValue(_ parameter: Parameter) -> Double? {
    switch parameter.value {
    case .number(let value): return value
    case .string(let text):
        let string = text.string
        guard string.wholeMatch(of: /\d{4}-\d{2}-\d{2}.*/) != nil else { return nil }
        let time = parseISOTime(string)
        return time.isFinite ? time : nil
    default: return nil
    }
}

public struct AnalyticsInput: Sendable {
    public var sheet: Sheet
    public var input: RenderInput
    public var compiled: CompiledView
    /// Rows of the totals query: the Total of a measure for each scope
    public var totalRows: [Row]?
    public var parameters: [Parameter]
    public var parameterValue: ParameterValue

    public init(
        sheet: Sheet, input: RenderInput, compiled: CompiledView, totalRows: [Row]?,
        parameters: [Parameter], parameterValue: @escaping ParameterValue = defaultParameterValue
    ) {
        self.sheet = sheet
        self.input = input
        self.compiled = compiled
        self.totalRows = totalRows
        self.parameters = parameters
        self.parameterValue = parameterValue
    }
}

/// The pill on Rows or Columns with this id
public func axisPill(_ sheet: Sheet, _ pillId: Id) -> Pill? {
    (sheet.rows + sheet.columns).first { $0.id == pillId }
}

/// p-values as Describe Trend Line writes them
public func formatPValue(_ p: Double) -> String {
    if !p.isFinite { return "–" }
    if p < 0.0001 { return "< 0.0001" }
    return formatValue(.number(p), .d3(".4f"))
}

/// 1st, 2nd, 3rd, 4th, 11th, 25th
func ordinal(_ n: Double) -> String {
    let text = jsString(n)
    let rest = n.truncatingRemainder(dividingBy: 100)
    if rest >= 11 && rest <= 13 { return "\(text)th" }
    let last = n.truncatingRemainder(dividingBy: 10)
    let suffix =
        last == 1 ? "st" : last == 2 ? "nd" : last == 3 ? "rd" : "th"
    return text + suffix
}

/// `Math.round`: halves go up
private func roundHalfUp(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

private func numbers(_ rows: [Row], _ marks: [Int], _ column: String) -> [Double] {
    marks.compactMap { index in
        if case .number(let value)? = rows[index][column], value.isFinite { return value }
        return nil
    }
}

/// x values as numbers for fitting: dates count days
private func xNumber(_ value: Scalar?, time: Bool) -> Double {
    if time {
        if case .string(let text)? = value { return parseISOTime(text.string) / day }
        return .nan
    }
    if case .number(let number)? = value { return number }
    return .nan
}

private func yNumber(_ value: Scalar?) -> Double {
    switch value {
    case .number(let number)?: number
    case .bool(let flag)?: flag ? 1 : 0
    case .null?: 0
    case .string(let text)?: Double(text.string.trimmingCharacters(in: .whitespaces)) ?? .nan
    case nil: .nan
    }
}

private func isNumeric(_ axis: Axis) -> Bool {
    if case .numbers = axis.domain { return true }
    return false
}

private func labelText(_ label: AnalyticsLabel, value: String, computation: String) -> String? {
    switch label {
    case .none: nil
    case .value: value
    case .computation: computation
    case .custom(let text):
        text.string.replacingOccurrences(of: "<Value>", with: value)
            .replacingOccurrences(of: "<Computation>", with: computation)
    }
}

/// Every analytics item of the sheet that draws against the marks, computed from the marks on
/// screen (total rows excluded). Forecasts, clusters and box plots are #112's.
public func computeAnalytics(_ options: AnalyticsInput) -> AnalyticsResult {
    let sheet = options.sheet
    let compiled = options.compiled
    let layout = options.input.layout
    let rows = options.input.rows
    let encoding = options.input.encoding
    let fields = encoding.fields
    var result = AnalyticsResult()
    func fmt(_ column: String, _ value: Double) -> String {
        formatValue(.number(value), fields[column]?.format)
    }
    func caption(_ column: String) -> String { fields[column]?.label ?? column }
    func isMark(_ index: Int) -> Bool { !rows[index].isTotal }

    let rowHeaders = flattenHeaders(layout.rowHeaders)
    let colHeaders = flattenHeaders(layout.colHeaders)
    // A pane is a total pane when one of its header lines is a total line
    func totalLine(_ path: [HeaderNode]?) -> Bool {
        (path ?? []).contains { $0.value == .null && $0.label != nil }
    }
    let paneIsTotal = layout.panes.map { pane in
        totalLine(pane.row < rowHeaders.leaves.count ? rowHeaders.leaves[pane.row] : nil)
            || totalLine(pane.col < colHeaders.leaves.count ? colHeaders.leaves[pane.col] : nil)
    }

    // Totals: rows of the totals query by grouping set
    let dims = compiled.plan.totals?.dims ?? []
    let shelves = compiled.paneLayout
    let pageColumns = shelves.pages.map(\.column)
    let headerColumns = (shelves.rows.headers + shelves.columns.headers).map(\.column)
        .filter { dims.contains($0) }
    let axisColumns = (shelves.rows.axes + shelves.columns.axes).flatMap { $0.pills.map(\.column) }
        .filter { dims.contains($0) }

    func totalOf(_ scope: AnalyticsScope, _ column: String, _ marks: [Int]) -> Double? {
        let keep: [String] =
            switch scope {
            case .table: pageColumns
            case .pane: pageColumns + headerColumns
            case .cell: pageColumns + headerColumns + axisColumns
            }
        let mask = groupingMask(dims, keep: keep)
        guard let first = marks.first(where: isMark), let totalRows = options.totalRows else {
            return nil
        }
        let mark = rows[first]
        let found = totalRows.first { row in
            groupingOf(row) == mask
                && keep.allSatisfy { !dims.contains($0) || row.value($0) == mark.value($0) }
        }
        if case .number(let value)? = found?[column] { return value }
        return nil
    }

    // The column a measure value reads: the axis itself when it is the axis pill's measure
    func valueColumn(_ value: AnalyticsValue, _ axis: Axis, _ pillId: Id) -> String? {
        guard case .measure(let measure) = value else { return nil }
        let column = compiled.plan.columns.first {
            $0.role == .measure && $0.field == measure.field
                && $0.aggregation == measure.aggregation
        }
        if let column, column.pills.contains(pillId) { return axis.field }
        if let column { return column.name }
        return axisPill(sheet, pillId)?.field == measure.field ? axis.field : nil
    }

    struct Resolved {
        var value: Double
        var name: String
        var values: [Double]
    }

    func resolve(
        _ value: AnalyticsValue, _ scope: AnalyticsScope, _ axis: Axis, _ pillId: Id,
        _ marks: [Int]
    ) -> Resolved? {
        switch value {
        case .constant(let constant): return Resolved(value: constant, name: "Constant", values: [])
        case .parameter(let id):
            guard let parameter = options.parameters.first(where: { $0.id == id }),
                let resolved = options.parameterValue(parameter)
            else { return nil }
            return Resolved(value: resolved, name: parameter.name.string, values: [])
        case .measure(let measure):
            guard let column = valueColumn(value, axis, pillId) else { return nil }
            let values = numbers(rows, marks.filter(isMark), column)
            let name = computationLabels[measure.computation] ?? ""
            if measure.computation == .total {
                // Re-aggregated by the engine; additive measures can fall back to the marks
                if let total = totalOf(scope, column, marks) {
                    return Resolved(value: total, name: name, values: values)
                }
                let additive = measure.aggregation == .sum || measure.aggregation == .count
                return additive && !values.isEmpty
                    ? Resolved(value: Stats.sum(values), name: name, values: values) : nil
            }
            if values.isEmpty { return nil }
            let computed: Double =
                switch measure.computation {
                case .sum, .total: Stats.sum(values)
                case .min: Stats.min(values)
                case .max: Stats.max(values)
                case .avg: Stats.mean(values)
                case .median: Stats.median(values)
                }
            return Resolved(value: computed, name: name, values: values)
        }
    }

    struct ScopeGroup {
        var panes: [Int]
        var marks: [Int]
        var cell: [Int]?
    }

    // Scope groups for an item on an axis: pane indices to draw in, and the marks
    func scopeGroups(_ axis: Axis, _ scope: AnalyticsScope) -> [ScopeGroup] {
        let onAxis = layout.panes.indices.filter {
            (axis.orientation == .x ? layout.panes[$0].xAxis : layout.panes[$0].yAxis) == axis.id
        }
        if scope == .table {
            return [
                ScopeGroup(
                    panes: onAxis,
                    marks: onAxis.flatMap { layout.panes[$0].marks.map { Int($0) }.filter(isMark) })
            ]
        }
        var groups: [ScopeGroup] = []
        for index in onAxis where !paneIsTotal[index] {
            let pane = layout.panes[index]
            let marks = pane.marks.map { Int($0) }.filter(isMark)
            if marks.isEmpty { continue }
            let crossId = axis.orientation == .x ? pane.yAxis : pane.xAxis
            let cross = layout.axes.first { $0.id == crossId }
            guard scope == .cell, let cross else {
                groups.append(ScopeGroup(panes: [index], marks: marks))
                continue
            }
            var order: [Scalar] = []
            var cells: [Scalar: [Int]] = [:]
            for mark in marks {
                let key = rows[mark].value(cross.field)
                if cells[key] == nil { order.append(key) }
                cells[key, default: []].append(mark)
            }
            for key in order {
                groups.append(ScopeGroup(panes: [index], marks: cells[key]!, cell: cells[key]!))
            }
        }
        return groups
    }

    func findAxis(_ pillId: Id) -> Axis? {
        layout.axes.first { $0.id == "x:\(pillId.string)" || $0.id == "y:\(pillId.string)" }
    }

    func computeTrend(_ item: TrendLine) {
        var drawn = false
        var colorField: String?
        if let color = encoding.color, color.type == .discrete { colorField = color.field }
        for (index, pane) in layout.panes.enumerated() {
            guard let xAxis = layout.axes.first(where: { $0.id == pane.xAxis }),
                let yAxis = layout.axes.first(where: { $0.id == pane.yAxis }), isNumeric(yAxis),
                !paneIsTotal[index]
            else { continue }
            let time = !isNumeric(xAxis)
            let marks = pane.marks.map { Int($0) }.filter(isMark)
            var order: [Scalar?] = []
            var split: [Scalar?: [Int]] = [:]
            for mark in marks {
                let key: Scalar? =
                    item.perColor && colorField != nil ? rows[mark].value(colorField!) : nil
                if split[key] == nil { order.append(key) }
                split[key, default: []].append(mark)
            }
            for key in order {
                let group = split[key]!
                let points = group.map {
                    (
                        x: xNumber(rows[$0][xAxis.field], time: time),
                        y: yNumber(rows[$0][yAxis.field])
                    )
                }
                guard
                    let fit = fitTrend(
                        points,
                        TrendFitModel(item.model, forceZeroIntercept: item.forceZeroIntercept))
                else { continue }
                drawn = true
                let name = trendModelLabels[fit.model.type] ?? ""
                var member = ""
                if key != nil, let colorField {
                    member = formatValue(
                        rows[group[0]].value(colorField), fields[colorField]?.format)
                }
                var tooltipRows = [
                    TooltipRow(
                        label: "Equation",
                        value: fit.equation { formatValue(.number($0), .d3(".4~g")) }),
                    TooltipRow(
                        label: "R-squared", value: formatValue(.number(fit.rSquared), .d3(".4f"))),
                    TooltipRow(label: "p-value", value: formatPValue(fit.pValue)),
                    TooltipRow(label: "Points", value: String(fit.n)),
                ]
                if fit.dropped > 0 {
                    tooltipRows.append(
                        TooltipRow(label: "Left out (≤ 0)", value: String(fit.dropped)))
                }
                result.groups.append(
                    .trend(
                        TrendGroup(
                            item: item.id, confidenceBands: item.confidenceBands, pane: index,
                            xAxis: xAxis, yAxis: yAxis, marks: group, perColor: key != nil,
                            time: time, fit: fit,
                            tooltip: Tooltip(
                                title: "\(name) trend\(member.isEmpty ? "" : " · \(member)")",
                                rows: tooltipRows))))
            }
        }
        if !drawn { result.warnings.append("A trend line needs a continuous axis across and down") }
    }

    for item in sheet.analytics {
        let placement: AxisPlacement
        switch item {
        case .trendLine(let trend):
            computeTrend(trend)
            continue
        case .forecast, .cluster, .boxPlot:
            // Forecasts, clusters and box plots change or summarise the marks (#112)
            continue
        case .referenceLine(let line): placement = line.placement
        case .referenceBand(let band): placement = band.placement
        case .distributionBand(let band): placement = band.placement
        }

        guard let axis = findAxis(placement.axisPillId) else {
            result.warnings.append("A reference line’s axis is no longer in the view")
            continue
        }
        guard isNumeric(axis) else {
            result.warnings.append("Reference lines on a date axis aren’t drawn yet")
            continue
        }
        let measure = caption(axis.field)
        let pillId = placement.axisPillId
        let scope = placement.scope

        for group in scopeGroups(axis, scope) {
            func add(
                _ kind: ReferenceKind, lines: [RefLine], fills: [RefFill], values: [Double],
                tooltip: Tooltip
            ) {
                result.groups.append(
                    .reference(
                        ReferenceGroup(
                            item: item.id, kind: kind, axis: axis, panes: group.panes,
                            cell: group.cell, lines: lines, fills: fills, values: values,
                            tooltip: tooltip)))
            }

            switch item {
            case .referenceLine(let line):
                guard let resolved = resolve(line.value, scope, axis, pillId, group.marks) else {
                    continue
                }
                let text = fmt(axis.field, resolved.value)
                var fills: [RefFill] = []
                var tooltipRows = [TooltipRow(label: resolved.name, value: text)]
                var confidence: (Double, Double)?
                if case .measure(let value) = line.value, let level = line.confidence {
                    if value.computation == .avg {
                        confidence = Stats.meanInterval(resolved.values, level)
                    } else if value.computation == .median {
                        confidence = Stats.medianInterval(resolved.values, level)
                    }
                    if let (low, high) = confidence {
                        fills.append(RefFill(from: low, to: high, shade: 1))
                        tooltipRows.append(
                            TooltipRow(
                                label: "\(jsString(roundHalfUp(level * 100)))% CI",
                                value: "\(fmt(axis.field, low)) – \(fmt(axis.field, high))"))
                    }
                }
                var title = resolved.name
                if case .measure = line.value { title = "\(resolved.name) of \(measure)" }
                add(
                    .referenceLine,
                    lines: [
                        RefLine(
                            value: resolved.value,
                            text: labelText(line.label, value: text, computation: resolved.name))
                    ],
                    fills: fills,
                    values: confidence.map { [resolved.value, $0.0, $0.1] } ?? [resolved.value],
                    tooltip: Tooltip(title: title, rows: tooltipRows))

            case .referenceBand(let band):
                guard let from = resolve(band.from, scope, axis, pillId, group.marks),
                    let to = resolve(band.to, scope, axis, pillId, group.marks)
                else { continue }
                let low = min(from.value, to.value)
                let high = max(from.value, to.value)
                let value = "\(fmt(axis.field, low)) – \(fmt(axis.field, high))"
                let text = labelText(
                    band.label, value: value, computation: "\(from.name) to \(to.name)")
                add(
                    .referenceBand, lines: text.map { [RefLine(value: high, text: $0)] } ?? [],
                    fills: [RefFill(from: low, to: high, shade: 1)], values: [low, high],
                    tooltip: Tooltip(
                        title: "Band of \(measure)",
                        rows: [
                            TooltipRow(label: from.name, value: fmt(axis.field, from.value)),
                            TooltipRow(label: to.name, value: fmt(axis.field, to.value)),
                        ]))

            case .distributionBand(let band):
                // Cuts computed from the marks of the group
                let column = axis.field
                let values = numbers(rows, group.marks, column)
                if values.isEmpty { continue }
                let ascending = Stats.sorted(values)
                var cuts: [(value: Double, name: String)] = []
                switch band.distribution {
                case .percentages(let percents, let of):
                    guard let total = resolve(of, scope, axis, pillId, group.marks) else {
                        continue
                    }
                    for p in percents {
                        cuts.append((p / 100 * total.value, "\(jsString(p))% of \(total.name)"))
                    }
                case .percentiles(let percents):
                    for p in percents {
                        cuts.append(
                            (Stats.quantileSorted(ascending, p / 100), "\(ordinal(p)) percentile"))
                    }
                case .quantiles(let tiles):
                    for i in 1..<tiles {
                        cuts.append(
                            (
                                Stats.quantileSorted(ascending, Double(i) / Double(tiles)),
                                "Quantile \(i) of \(tiles)"
                            ))
                    }
                case .stdDev(let factors, let sample):
                    let average = Stats.mean(values)
                    let sd = Stats.stddev(values, sample: sample)
                    if !sd.isFinite { continue }
                    for factor in factors {
                        let sign = factor > 0 ? "+" : factor < 0 ? "−" : ""
                        cuts.append((average + factor * sd, "\(sign)\(jsString(abs(factor))) SD"))
                    }
                }
                // A stable sort, like Array.prototype.sort
                cuts = cuts.enumerated().sorted {
                    $0.element.value != $1.element.value
                        ? $0.element.value < $1.element.value : $0.offset < $1.offset
                }.map(\.element)

                // Regions between cuts. Symmetric shades darkest in the middle, like a bell;
                // otherwise each region alternates so neighbours stay apart.
                var fills: [RefFill] = []
                if cuts.count > 1 {
                    for i in 1..<cuts.count {
                        let middle = Double(cuts.count - 2) / 2
                        let distance = abs(Double(i - 1) - middle)
                        let shade =
                            band.symmetric ? 1 - distance / (middle + 1) : i % 2 == 1 ? 1 : 0.55
                        fills.append(
                            RefFill(from: cuts[i - 1].value, to: cuts[i].value, shade: shade))
                    }
                }
                let lines = cuts.map {
                    RefLine(
                        value: $0.value,
                        text: labelText(
                            band.label, value: fmt(column, $0.value), computation: $0.name))
                }
                var single = false
                if case .percentiles = band.distribution, cuts.count == 1 { single = true }
                add(
                    .distributionBand, lines: lines, fills: fills, values: cuts.map(\.value),
                    tooltip: Tooltip(
                        title: single
                            ? "\(cuts[0].name) of \(measure)" : "Distribution of \(measure)",
                        rows: cuts.map {
                            TooltipRow(label: $0.name, value: fmt(column, $0.value))
                        }))

            case .trendLine, .forecast, .cluster, .boxPlot:
                continue
            }
        }
    }
    return result
}

/// Grow numeric axes so every reference line and band is on screen, the way the axis grows for
/// a constant line far from the data
public func widenForAnalytics(_ layout: PaneLayout, _ result: AnalyticsResult) -> PaneLayout {
    var extents: [AxisId: (Double, Double)] = [:]
    for case .reference(let group) in result.groups {
        let values = group.values + group.fills.flatMap { [$0.from, $0.to] }
        var extent = extents[group.axis.id] ?? (.infinity, -.infinity)
        for value in values where value.isFinite {
            extent = (min(extent.0, value), max(extent.1, value))
        }
        extents[group.axis.id] = extent
    }
    if extents.isEmpty { return layout }
    var copy = layout
    copy.axes = layout.axes.map { axis in
        guard let extent = extents[axis.id], case .numbers(let low, let high) = axis.domain,
            extent.0 <= extent.1
        else { return axis }
        var widened = axis
        widened.domain = .numbers(min(low, extent.0), max(high, extent.1))
        return widened
    }
    return copy
}
