import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Region and Segment down, SUM(Sales) across
@MainActor
func analyticsWorkbook(_ build: (inout Sheet) -> Void = { _ in }) -> Workbook {
    marksWorkbook { sheet in
        sheet.rows = [Pill(id: "p1", field: "region"), Pill(id: "p2", field: "segment")]
        sheet.columns = [Pill(id: "p3", field: "sales", aggregation: .sum)]
        build(&sheet)
    }
}

/// What the renderer would have drawn: one SUM(Sales) axis across, two header levels down.
/// Only the parts the drop targets read. The total row is left out of the average.
func analyticsInput(trendable: Bool = false) -> RenderInput {
    let headers = [
        HeaderNode(
            field: "region", value: .string("East"),
            children: [HeaderNode(field: "segment", value: .string("Consumer"))])
    ]
    return RenderInput(
        layout: PaneLayout(
            rowHeaders: headers, colHeaders: [],
            panes: [
                Pane(row: 0, col: 0, marks: [], xAxis: "x:p3", yAxis: trendable ? "y:p9" : nil)
            ],
            axes: [
                Axis(
                    id: "x:p3", field: "m0", orientation: .x, domain: .numbers(0, 100),
                    sharedBy: .column)
            ]),
        rows: [
            ["m0": .number(10)], ["m0": .number(30)],
            ["m0": .number(50), totalColumn: .bool(true)],
        ],
        encoding: RenderEncoding(markType: .bar, fields: ["m0": FieldInfo(label: "SUM(Sales)")]))
}

/// The drop rules and the items each drop builds (port of the pure part of
/// src/ui/analytics/analytics.test.tsx)
@MainActor @Suite struct AnalyticsCatalogTests {
    let dataSource = SampleWorkbook.workbook.dataSources[0]

    func context(_ workbook: Workbook = analyticsWorkbook(), trendable: Bool = false)
        -> DropContext
    {
        dropContext(workbook.sheets[0], dataSource, analyticsInput(trendable: trendable))
    }

    func item(_ key: PaletteItem.Key) -> PaletteItem { .named(key) }

    func apply(_ command: Command?, to workbook: Workbook) throws -> Workbook {
        try #require(command).apply(workbook)
    }

    // MARK: The palette

    @Test func `the palette has three groups and leaves box plots, forecasts and clusters to #112`()
    {
        #expect(PaletteGroup.allCases.map(\.rawValue) == ["Summarize", "Model", "Custom"])
        #expect(
            PaletteItem.all.map(\.label) == [
                "Constant Line", "Average Line", "Median with Quartiles", "Percentile Line",
                "Totals", "Average with 95% CI", "Median with 95% CI", "Trend Line",
                "Reference Line", "Reference Band", "Distribution Band",
            ])
        #expect(
            PaletteItem.all.filter(\.editsAfterDrop).map(\.key) == [
                .constant, .referenceLine, .referenceBand, .distributionBand,
            ])
    }

    // MARK: Drop targets

    @Test func `offers Table, Pane and Cell for each measure axis`() {
        let context = context()
        #expect(context.axes.count == 1)
        #expect(context.axes.first?.pillId == "p3")
        #expect(context.axes.first?.caption == "SUM(Sales)")
        #expect(context.axes.first?.average == 20)
        let targets = targetsFor(item(.average), context)
        #expect(
            targets.map { "\($0.group ?? "") \($0.label)" } == [
                "SUM(Sales) Table", "SUM(Sales) Pane", "SUM(Sales) Cell",
            ])
        #expect(targets.allSatisfy { $0.disabled == nil })
        #expect(targets.first?.target == .axis(pillId: "p3", scope: .table))
    }

    @Test func `needs a continuous axis across and down for a trend line`() {
        let flat = targetsFor(item(.trend), context())
        #expect(flat.allSatisfy { $0.disabled == "Needs a continuous axis across and down" })
        let scatter = targetsFor(item(.trend), context(trendable: true))
        #expect(
            scatter.map(\.label) == ["Linear", "Logarithmic", "Exponential", "Power", "Polynomial"])
        #expect(scatter.allSatisfy { $0.disabled == nil })
    }

    @Test func `offers subtotals only with two headers on a shelf`() {
        let targets = targetsFor(item(.totals), context())
        #expect(targets.map(\.label) == ["Subtotals", "Column Grand Totals", "Row Grand Totals"])
        #expect(targets.map(\.disabled) == [nil, nil, "Needs headers on Columns"])

        let oneHeader = analyticsWorkbook { $0.rows = [Pill(id: "p1", field: "region")] }
        let input = RenderInput(
            layout: PaneLayout(
                rowHeaders: [HeaderNode(field: "region", value: .string("East"))]),
            rows: [], encoding: RenderEncoding(markType: .bar))
        let single = targetsFor(item(.totals), dropContext(oneHeader.sheets[0], dataSource, input))
        #expect(single.first?.disabled == "Needs two or more headers on Rows or Columns")
    }

    @Test func `says grand totals that are on are already shown`() {
        let workbook = analyticsWorkbook { $0.totals.columnGrandTotals = true }
        let targets = targetsFor(item(.totals), context(workbook))
        #expect(targets[1].disabled == "Already shown")
    }

    @Test func `with no scene yet the axes and headers come from the sheet`() {
        let context = dropContext(analyticsWorkbook().sheets[0], dataSource, nil)
        #expect(context.axes.map(\.pillId) == ["p3"])
        #expect(context.axes.first?.caption == "SUM(Sales)")
        #expect(context.axes.first?.average == 0)
        #expect(context.rowHeaders == 2)
        #expect(context.columnHeaders == 0)
        #expect(context.subtotalPills == ["p1"])
        #expect(!context.trendable)

        let scatter = analyticsWorkbook {
            $0.rows = [Pill(id: "p9", field: "profit", aggregation: .sum)]
        }
        #expect(dropContext(scatter.sheets[0], dataSource, nil).trendable)
    }

    @Test func `nothing to draw against without a measure axis`() {
        let workbook = analyticsWorkbook { $0.columns = [] }
        let context = dropContext(workbook.sheets[0], dataSource, nil)
        #expect(targetsFor(item(.average), context).isEmpty)
    }

    // MARK: Items and commands

    @Test func `adds Median with Quartiles as a line and a band in one command`() throws {
        let workbook = analyticsWorkbook()
        let command = dropCommand(
            item(.medianQuartiles), .axis(pillId: "p3", scope: .pane), context())
        #expect(command?.label == "Add Median with Quartiles")
        let after = try apply(command, to: workbook)
        let items = after.sheets[0].analytics
        #expect(items.count == 2)
        guard case .referenceLine(let line) = items.first,
            case .distributionBand(let band) = items.last
        else {
            Issue.record("expected a line and a band, got \(items)")
            return
        }
        #expect(line.placement.scope == .pane)
        #expect(line.placement.axisPillId == "p3")
        #expect(
            line.value
                == .measure(MeasureValue(field: "sales", aggregation: .sum, computation: .median)))
        #expect(band.distribution == .percentiles(values: [25, 75]))
        #expect(band.label == .none)
        // Each got its own id
        #expect(Set(items.map(\.id)).count == 2)
    }

    @Test func `starts a constant line at a round number near the marks' average`() {
        let items = buildItems(.constant, .axis(pillId: "p3", scope: .table), context())
        guard case .referenceLine(let line)? = items.first else {
            Issue.record("expected a line")
            return
        }
        #expect(line.value == .constant(20))
        #expect(line.label == .value)
    }

    @Test(arguments: [
        (PaletteItem.Key.average, "Average Line"), (.referenceLine, "Average Line"),
        (.averageCI, "Average Line with 95% CI"), (.medianCI, "Median Line with 95% CI"),
        (.percentile, "Percentile Line"), (.referenceBand, "Reference Band"),
        (.distributionBand, "Distribution Band"), (.constant, "Constant Line"),
    ])
    func `each axis item builds what its name says`(key: PaletteItem.Key, label: String) {
        let items = buildItems(key, .axis(pillId: "p3", scope: .cell), context())
        #expect(items.count == 1)
        #expect(items.first.map(itemLabel) == label)
        #expect(items.first?.placement?.scope == .cell)
    }

    @Test func `a reference band runs from the minimum to the maximum`() {
        let items = buildItems(.referenceBand, .axis(pillId: "p3", scope: .table), context())
        guard case .referenceBand(let band)? = items.first else {
            Issue.record("expected a band")
            return
        }
        #expect(
            band.from
                == .measure(MeasureValue(field: "sales", aggregation: .sum, computation: .min)))
        #expect(
            band.to == .measure(MeasureValue(field: "sales", aggregation: .sum, computation: .max)))
    }

    @Test func `a distribution band starts at one standard deviation each side`() {
        let items = buildItems(.distributionBand, .axis(pillId: "p3", scope: .table), context())
        guard case .distributionBand(let band)? = items.first else {
            Issue.record("expected a band")
            return
        }
        #expect(band.distribution == .stdDev(factors: [-1, 1], sample: true))
        #expect(band.symmetric)
    }

    @Test(arguments: TrendType.allCases)
    func `a trend line drops on its model`(model: TrendType) throws {
        let command = dropCommand(item(.trend), .model(model), context(trendable: true))
        #expect(command?.label == "Add \(model.label) Trend Line")
        let after = try apply(command, to: analyticsWorkbook())
        guard case .trendLine(let trend)? = after.sheets[0].analytics.first else {
            Issue.record("expected a trend line")
            return
        }
        #expect(trend.model == (model == .polynomial ? .polynomial(degree: 3) : model.model))
        #expect(trend.perColor && trend.confidenceBands && !trend.forceZeroIntercept)
    }

    @Test func `an axis that is not in the view builds nothing`() {
        #expect(dropCommand(item(.average), .axis(pillId: "p9", scope: .table), context()) == nil)
    }

    @Test func `turns subtotals on for the outer header and off again with Totals`() throws {
        var workbook = analyticsWorkbook()
        let subtotals = dropCommand(item(.totals), .totals(.subtotals), context())
        #expect(subtotals?.label == "Add all subtotals")
        workbook = try apply(subtotals, to: workbook)
        let grand = dropCommand(item(.totals), .totals(.columnGrand), context())
        #expect(grand?.label == "Show column grand totals")
        workbook = try apply(grand, to: workbook)
        #expect(workbook.sheets[0].rows.map { $0.subtotals == true } == [true, false])
        #expect(workbook.sheets[0].totals.columnGrandTotals)
        #expect(totalsSummary(workbook.sheets[0]) == "Column grand totals, Subtotals")

        let row = dropCommand(item(.totals), .totals(.rowGrand), context())
        #expect(row?.label == "Show row grand totals")

        let cleared = try clearTotalsCommand(workbook.sheets[0]).apply(workbook)
        #expect(cleared.sheets[0].rows.allSatisfy { $0.subtotals == nil })
        #expect(!cleared.sheets[0].totals.columnGrandTotals)
        #expect(totalsSummary(cleared.sheets[0]) == nil)
    }

    @Test func `an edit that changes nothing gives back the same workbook`() throws {
        let workbook = try apply(
            dropCommand(item(.average), .axis(pillId: "p3", scope: .table), context()),
            to: analyticsWorkbook())
        let line = workbook.sheets[0].analytics[0]
        let command = updateItemCommand(sheetId: "sheet1", item: line, label: "Average Line")
        #expect(command.label == "Edit Average Line")
        #expect(try command.apply(workbook) == workbook)
    }

    @Test func `the totals dialog writes grand totals, sides, using and subtotals at once`() throws
    {
        let workbook = analyticsWorkbook()
        let sheet = workbook.sheets[0]
        var totals = sheet.totals
        totals.rowGrandTotals = true
        totals.rowGrandTotalsAt = .left
        totals.using = .avg
        let pills = subtotalPills(sheet, dataSource)
        #expect(pills == ["p1"])
        let after = try editTotalsCommand(
            sheet: sheet, totals: totals, subtotals: true, subtotalPills: pills
        ).apply(workbook)
        #expect(after.sheets[0].totals == totals)
        #expect(after.sheets[0].rows.map { $0.subtotals == true } == [true, false])
    }

    // MARK: Names

    @Test func `names every kind of item`() {
        let on = AxisPlacement(id: "a1", scope: .table, axisPillId: "p3")
        let sum = AnalyticsValue.measure(
            MeasureValue(field: "sales", aggregation: .sum, computation: .sum))
        let items: [(AnalyticsItem, String)] = [
            (.referenceLine(ReferenceLine(placement: on, value: sum, label: .none)), "Sum Line"),
            (
                .referenceLine(
                    ReferenceLine(placement: on, value: .parameter("top_n"), label: .none)),
                "Parameter Line"
            ),
            (
                .referenceLine(
                    ReferenceLine(placement: on, value: sum, label: .none, confidence: 0.9)),
                "Sum Line with 90% CI"
            ),
            (
                .distributionBand(
                    DistributionBand(
                        placement: on, distribution: .quantiles(tiles: 4), symmetric: false,
                        label: .none)), "Distribution Band"
            ),
            (
                .boxPlot(BoxPlot(placement: on, whiskers: .iqr, hideUnderlyingMarks: false)),
                "Box Plot"
            ),
            (
                .trendLine(
                    TrendLine(
                        id: "a2", model: .polynomial(degree: 4), perColor: true,
                        confidenceBands: false, forceZeroIntercept: false)),
                "Polynomial Trend Line"
            ),
            (
                .forecast(
                    Forecast(
                        id: "a3", length: .auto, model: .auto, ignoreLast: 0,
                        fillMissingWithZero: false, predictionInterval: .p95)), "Forecast"
            ),
            (.cluster(Cluster(id: "a4", clusters: .auto, variables: ["sales"])), "Clusters"),
        ]
        for (item, label) in items {
            #expect(itemLabel(item) == label)
        }
    }

    @Test func `lists where an item is drawn`() {
        let captions = pillCaptions(analyticsWorkbook().sheets[0], dataSource)
        let line = AnalyticsItem.referenceLine(
            ReferenceLine(
                placement: AxisPlacement(id: "a1", scope: .pane, axisPillId: "p3"),
                value: .constant(1), label: .none))
        #expect(itemDetail(line, captions: captions) == "SUM(Sales) · Pane")
        let trend = AnalyticsItem.trendLine(
            TrendLine(
                id: "a2", model: .linear, perColor: true, confidenceBands: true,
                forceZeroIntercept: false))
        #expect(itemDetail(trend, captions: captions) == "Every pane")
    }

    @Test(arguments: [
        (20.0, 20.0), (1234.5, 1200.0), (0.0344, 0.034), (-87.0, -87.0), (-1_550.0, -1_500.0),
        (0.0, 0.0), (Double.nan, 0.0), (5.0, 5.0), (99.6, 100.0),
    ])
    func `rounds to two significant digits`(value: Double, nice: Double) {
        #expect(roundNice(value) == nice)
    }

    // MARK: Dialog helpers

    @Test func `reads a list of numbers`() {
        #expect(parseNumberList("60, 80") == [60, 80])
        #expect(parseNumberList("10;90  95") == [10, 90, 95])
        #expect(parseNumberList("10, x") == nil)
        #expect(parseNumberList("  ") == nil)
        #expect(formatNumber(25) == "25")
        #expect(formatNumber(-0.5) == "-0.5")
    }

    @Test func `refuses a draft the spec would refuse`() {
        let on = AxisPlacement(id: "a1", scope: .table, axisPillId: "p3")
        func band(_ distribution: Distribution) -> AnalyticsItem {
            .distributionBand(
                DistributionBand(
                    placement: on, distribution: distribution, symmetric: false, label: .none))
        }
        #expect(analyticsDraftProblem(band(.percentiles(values: [10, 90]))) == nil)
        #expect(
            analyticsDraftProblem(band(.percentiles(values: [10, 120])))
                == "Percentiles go from 0 to 100")
        #expect(
            analyticsDraftProblem(band(.quantiles(tiles: 12))) == "Quantiles go from 3 to 10 tiles")
        let trend = AnalyticsItem.trendLine(
            TrendLine(
                id: "a2", model: .polynomial(degree: 9), perColor: true, confidenceBands: true,
                forceZeroIntercept: false))
        #expect(analyticsDraftProblem(trend) == "A polynomial's degree goes from 2 to 8")
    }
}
