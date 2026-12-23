import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation

// The Analytics pane's palette: what each entry adds and where it can be dropped (port of
// src/ui/analytics/catalog.ts). Pure, so the drop rules and the items they build are tested
// without a view.
//
// Reference lines, bands and distributions drop on an axis at a scope (Table, Pane, Cell). A
// trend line drops on a model. Totals drop on which totals to show. Box plots, forecasts and
// clusters (#112) add their palette entries, a target kind each and a case in `targetsFor`.

/// What the drop zones offer while an entry is dragged
enum TargetKind: Hashable, Sendable {
    case axis
    case model
    case totals
}

enum TrendType: String, CaseIterable, Hashable, Sendable {
    case linear, logarithmic, exponential, power, polynomial

    var label: String {
        switch self {
        case .linear: "Linear"
        case .logarithmic: "Logarithmic"
        case .exponential: "Exponential"
        case .power: "Power"
        case .polynomial: "Polynomial"
        }
    }

    init(_ model: TrendModel) {
        switch model {
        case .linear: self = .linear
        case .logarithmic: self = .logarithmic
        case .exponential: self = .exponential
        case .power: self = .power
        case .polynomial: self = .polynomial
        }
    }

    /// The model it builds. A polynomial starts at degree 3.
    var model: TrendModel {
        switch self {
        case .linear: .linear
        case .logarithmic: .logarithmic
        case .exponential: .exponential
        case .power: .power
        case .polynomial: .polynomial(degree: 3)
        }
    }
}

enum TotalsTarget: String, CaseIterable, Hashable, Sendable {
    case subtotals, columnGrand, rowGrand

    var label: String {
        switch self {
        case .subtotals: "Subtotals"
        case .columnGrand: "Column Grand Totals"
        case .rowGrand: "Row Grand Totals"
        }
    }
}

enum AnalyticsDropTarget: Hashable, Sendable {
    case axis(pillId: Id, scope: AnalyticsScope)
    case model(TrendType)
    case totals(TotalsTarget)
}

extension AnalyticsScope {
    var label: String {
        switch self {
        case .table: "Table"
        case .pane: "Pane"
        case .cell: "Cell"
        }
    }
}

enum PaletteGroup: String, CaseIterable, Hashable, Sendable {
    case summarize = "Summarize"
    case model = "Model"
    case custom = "Custom"
}

struct PaletteItem: Hashable, Sendable, Identifiable {
    enum Key: String, Hashable, Sendable {
        case constant, average, medianQuartiles, percentile, totals, averageCI, medianCI, trend
        case referenceLine, referenceBand, distributionBand
    }

    let key: Key
    let group: PaletteGroup
    let label: String
    let targets: TargetKind

    var id: Key { key }

    static let all: [PaletteItem] = [
        PaletteItem(key: .constant, group: .summarize, label: "Constant Line", targets: .axis),
        PaletteItem(key: .average, group: .summarize, label: "Average Line", targets: .axis),
        PaletteItem(
            key: .medianQuartiles, group: .summarize, label: "Median with Quartiles",
            targets: .axis),
        PaletteItem(key: .percentile, group: .summarize, label: "Percentile Line", targets: .axis),
        PaletteItem(key: .totals, group: .summarize, label: "Totals", targets: .totals),
        PaletteItem(key: .averageCI, group: .model, label: "Average with 95% CI", targets: .axis),
        PaletteItem(key: .medianCI, group: .model, label: "Median with 95% CI", targets: .axis),
        PaletteItem(key: .trend, group: .model, label: "Trend Line", targets: .model),
        PaletteItem(key: .referenceLine, group: .custom, label: "Reference Line", targets: .axis),
        PaletteItem(key: .referenceBand, group: .custom, label: "Reference Band", targets: .axis),
        PaletteItem(
            key: .distributionBand, group: .custom, label: "Distribution Band", targets: .axis),
    ]

    static func named(_ key: Key) -> PaletteItem {
        all.first { $0.key == key }!
    }

    /// The dialog opens right after these drops, since their value is the user's to pick
    var editsAfterDrop: Bool {
        [.constant, .referenceLine, .referenceBand, .distributionBand].contains(key)
    }
}

/// A measure axis in the view an item can be drawn against
struct ViewAxis: Hashable, Sendable {
    var pillId: Id
    var caption: String
    var orientation: DMRender.Axis.Orientation
    var field: Id
    var aggregation: Aggregation
    /// Mean of the marks on it, to start a constant line somewhere sensible
    var average: Double
}

/// What the view on screen allows
struct DropContext: Hashable, Sendable {
    var sheet: Sheet
    var axes: [ViewAxis]
    /// Some pane has a continuous axis across and down
    var trendable: Bool
    /// Header pills on Rows and Columns that can carry a subtotal (not the innermost)
    var subtotalPills: [Id]
    var rowHeaders: Int
    var columnHeaders: Int
}

/// What the view allows, from the sheet and the renderer's input. Before the first scene (or
/// with no engine) the axes and headers are read from the sheet's pills instead.
func dropContext(_ sheet: Sheet, _ dataSource: DataSource?, _ input: RenderInput?)
    -> DropContext
{
    let pills = sheet.rows + sheet.columns
    func resolved(_ pill: Pill) -> ResolvedPill? { dataSource.flatMap { resolvePill(pill, $0) } }
    func caption(_ pill: Pill) -> String {
        dataSource.map { pillTitle(pillText(pill, $0)) } ?? pill.field.string
    }
    func aggregation(_ pill: Pill) -> Aggregation {
        pill.aggregation ?? resolved(pill)?.aggregation ?? .sum
    }

    var axes: [ViewAxis] = []
    let trendable: Bool
    let rowHeaders: Int
    let columnHeaders: Int
    if let input {
        let layout = input.layout
        for axis in layout.axes {
            guard case .numbers = axis.domain else { continue }
            let pillId = Id(String(axis.id.dropFirst(2)))
            guard let pill = pills.first(where: { $0.id == pillId }) else { continue }
            var total = 0.0
            var count = 0
            for row in input.rows where row[totalColumn] != .bool(true) {
                if case .number(let value) = row[axis.field] {
                    total += value
                    count += 1
                }
            }
            axes.append(
                ViewAxis(
                    pillId: pillId,
                    caption: input.encoding.fields[axis.field]?.label ?? caption(pill),
                    orientation: axis.orientation, field: pill.field,
                    aggregation: aggregation(pill),
                    average: count > 0 ? total / Double(count) : 0))
        }
        trendable = layout.panes.contains { $0.xAxis != nil && $0.yAxis != nil }
        rowHeaders = depth(layout.rowHeaders)
        columnHeaders = depth(layout.colHeaders)
    } else {
        func continuous(_ pill: Pill) -> Bool {
            (pill.kind ?? resolved(pill)?.kind) == .continuous
                && (pill.aggregation != nil || resolved(pill)?.role == .measure)
        }
        let shelves: [(DMRender.Axis.Orientation, [Pill])] = [
            (.x, sheet.columns), (.y, sheet.rows),
        ]
        for (orientation, shelf) in shelves {
            for pill in shelf where continuous(pill) {
                axes.append(
                    ViewAxis(
                        pillId: pill.id, caption: caption(pill), orientation: orientation,
                        field: pill.field, aggregation: aggregation(pill), average: 0))
            }
        }
        trendable =
            sheet.columns.contains { (resolved($0)?.kind ?? $0.kind) == .continuous }
            && sheet.rows.contains { (resolved($0)?.kind ?? $0.kind) == .continuous }
        func headers(_ shelf: [Pill]) -> Int {
            shelf.filter { ($0.kind ?? resolved($0)?.kind ?? .discrete) == .discrete }.count
        }
        rowHeaders = headers(sheet.rows)
        columnHeaders = headers(sheet.columns)
    }

    func outer(_ shelf: [Pill], _ count: Int) -> [Id] {
        shelf.prefix(max(0, count - 1)).map(\.id)
    }
    return DropContext(
        sheet: sheet, axes: axes, trendable: trendable,
        subtotalPills: outer(sheet.rows, rowHeaders) + outer(sheet.columns, columnHeaders),
        rowHeaders: rowHeaders, columnHeaders: columnHeaders)
}

private func depth(_ nodes: [HeaderNode], level: Int = 1) -> Int {
    nodes.reduce(0) { deepest, node in
        max(deepest, level, depth(node.children, level: level + 1))
    }
}

/// One drop target a palette entry offers on this view
struct DropOffer: Hashable, Sendable, Identifiable {
    var target: AnalyticsDropTarget
    var label: String
    /// The axis caption for axis targets: one row per measure axis
    var group: String?
    /// Why it can't take the item, or nil when it can
    var disabled: String?

    var id: AnalyticsDropTarget { target }
}

/// The drop targets a palette entry offers on this view, and whether each is allowed
func targetsFor(_ item: PaletteItem, _ context: DropContext) -> [DropOffer] {
    switch item.targets {
    case .axis:
        return context.axes.flatMap { axis in
            AnalyticsScope.allCases.map { scope in
                DropOffer(
                    target: .axis(pillId: axis.pillId, scope: scope), label: scope.label,
                    group: axis.caption)
            }
        }
    case .model:
        return TrendType.allCases.map { model in
            DropOffer(
                target: .model(model), label: model.label,
                disabled: context.trendable ? nil : "Needs a continuous axis across and down")
        }
    case .totals:
        let totals = context.sheet.totals
        return TotalsTarget.allCases.map { which in
            var disabled: String?
            switch which {
            case .subtotals:
                if context.subtotalPills.isEmpty {
                    disabled = "Needs two or more headers on Rows or Columns"
                }
            case .columnGrand:
                if context.rowHeaders == 0 { disabled = "Needs headers on Rows" }
                if totals.columnGrandTotals { disabled = "Already shown" }
            case .rowGrand:
                if context.columnHeaders == 0 { disabled = "Needs headers on Columns" }
                if totals.rowGrandTotals { disabled = "Already shown" }
            }
            return DropOffer(target: .totals(which), label: which.label, disabled: disabled)
        }
    }
}

/// A round number near `value`, two significant digits
func roundNice(_ value: Double) -> Double {
    guard value.isFinite, value != 0 else { return 0 }
    let exponent = Int(log10(abs(value)).rounded(.down)) - 1
    // Half rounds up, as Math.round does on the web
    let steps = (value / pow(10, Double(exponent)) + 0.5).rounded(.down)
    // Dividing by 1000 rather than multiplying by 0.001 keeps 0.034 from being 0.034000000000000002
    return exponent < 0 ? steps / pow(10, Double(-exponent)) : steps * pow(10, Double(exponent))
}

/// The items a drop adds. Ids are left empty: `addAnalyticsItem` picks them.
func buildItems(_ key: PaletteItem.Key, _ target: AnalyticsDropTarget, _ context: DropContext)
    -> [AnalyticsItem]
{
    switch target {
    case .totals:
        return []
    case .model(let model):
        return [
            .trendLine(
                TrendLine(
                    id: "", model: model.model, perColor: true, confidenceBands: true,
                    forceZeroIntercept: false))
        ]
    case .axis(let pillId, let scope):
        guard let axis = context.axes.first(where: { $0.pillId == pillId }) else { return [] }
        let on = AxisPlacement(id: "", scope: scope, axisPillId: axis.pillId)
        func measure(_ computation: Computation) -> AnalyticsValue {
            .measure(
                MeasureValue(
                    field: axis.field, aggregation: axis.aggregation, computation: computation))
        }
        func line(_ value: AnalyticsValue, confidence: Double? = nil) -> AnalyticsItem {
            .referenceLine(
                ReferenceLine(placement: on, value: value, label: .value, confidence: confidence))
        }
        switch key {
        case .constant:
            return [line(.constant(roundNice(axis.average)))]
        case .average, .referenceLine:
            return [line(measure(.avg))]
        case .averageCI:
            return [line(measure(.avg), confidence: 0.95)]
        case .medianCI:
            return [line(measure(.median), confidence: 0.95)]
        case .medianQuartiles:
            return [
                line(measure(.median)),
                .distributionBand(
                    DistributionBand(
                        placement: on, distribution: .percentiles(values: [25, 75]),
                        symmetric: false, label: .none)),
            ]
        case .percentile:
            return [
                .distributionBand(
                    DistributionBand(
                        placement: on, distribution: .percentiles(values: [90]), symmetric: false,
                        label: .computation))
            ]
        case .referenceBand:
            return [
                .referenceBand(
                    ReferenceBand(
                        placement: on, from: measure(.min), to: measure(.max), label: .none))
            ]
        case .distributionBand:
            return [
                .distributionBand(
                    DistributionBand(
                        placement: on, distribution: .stdDev(factors: [-1, 1], sample: true),
                        symmetric: true, label: .none))
            ]
        case .totals, .trend:
            return []
        }
    }
}

/// The one command a drop runs, so a drop is one undo step
func dropCommand(_ item: PaletteItem, _ target: AnalyticsDropTarget, _ context: DropContext)
    -> Command?
{
    let sheetId = context.sheet.id
    switch target {
    case .totals(.subtotals):
        return subtotalsCommand(sheetId: sheetId, on: true, pillIds: context.subtotalPills)
    case .totals(.columnGrand):
        return totalsCommand(
            sheetId: sheetId, label: "Show column grand totals",
            TotalsChanges(columnGrandTotals: true))
    case .totals(.rowGrand):
        return totalsCommand(
            sheetId: sheetId, label: "Show row grand totals", TotalsChanges(rowGrandTotals: true))
    case .axis, .model:
        let items = buildItems(item.key, target, context)
        guard !items.isEmpty else { return nil }
        let label =
            if case .model(let model) = target { "\(model.label) Trend Line" } else {
                item.label
            }
        return addItemsCommand(sheetId: sheetId, label: label, items: items)
    }
}

extension Computation {
    var label: String {
        switch self {
        case .total: "Total"
        case .sum: "Sum"
        case .min: "Minimum"
        case .max: "Maximum"
        case .avg: "Average"
        case .median: "Median"
        }
    }
}

/// A short name for an item in the pane list, the dialog title and undo labels
func itemLabel(_ item: AnalyticsItem) -> String {
    switch item {
    case .referenceLine(let line):
        let name =
            switch line.value {
            case .constant: "Constant Line"
            case .parameter: "Parameter Line"
            case .measure(let measure): "\(measure.computation.label) Line"
            }
        guard let confidence = line.confidence else { return name }
        return "\(name) with \(Int((confidence * 100).rounded()))% CI"
    case .referenceBand:
        return "Reference Band"
    case .distributionBand(let band):
        if case .percentiles(let values) = band.distribution, values.count == 1 {
            return "Percentile Line"
        }
        return "Distribution Band"
    case .trendLine(let trend):
        return "\(TrendType(trend.model).label) Trend Line"
    case .boxPlot:
        return "Box Plot"
    case .forecast:
        return "Forecast"
    case .cluster:
        return "Clusters"
    }
}

extension AnalyticsItem {
    /// Where it is drawn, for items drawn against an axis
    var placement: AxisPlacement? {
        switch self {
        case .referenceLine(let item): item.placement
        case .referenceBand(let item): item.placement
        case .distributionBand(let item): item.placement
        case .boxPlot(let item): item.placement
        case .trendLine, .forecast, .cluster: nil
        }
    }
}
