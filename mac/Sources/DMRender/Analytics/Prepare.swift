import DMCompiler
import DMSpec

// The analytics stage of the pipeline (port of src/render/analytics/index.ts, without the
// forecasts and clusters #112 adds):
//
//   assemble → renderInput → prepareAnalytics: totals placed, analytics computed, axes widened
//   buildScene → drawAnalytics(result): fills under the marks, lines over them

/// The renderer input with the totals in it and its axes widened, and the analytics to draw
public struct PreparedAnalytics: Sendable {
    public var input: RenderInput
    public var analytics: AnalyticsResult
}

/// Totals into the grid, then the analytics items over the marks (never the totals), then axes
/// grown to show every reference value
public func prepareAnalytics(
    sheet: Sheet, input: RenderInput, compiled: CompiledView, pages: [[Scalar]] = [[]],
    page: Int = 0, totalRows: [Row]?, parameters: [Parameter],
    parameterValue: @escaping ParameterValue = defaultParameterValue
) -> PreparedAnalytics {
    let totalled = withTotals(
        TotalsInput(
            input: input, compiled: compiled, pages: pages, page: page, totals: sheet.totals,
            totalRows: totalRows))
    let analytics = computeAnalytics(
        AnalyticsInput(
            sheet: sheet, input: totalled, compiled: compiled, totalRows: totalRows,
            parameters: parameters, parameterValue: parameterValue))
    var widened = totalled
    widened.layout = widenForAnalytics(totalled.layout, analytics)
    return PreparedAnalytics(input: widened, analytics: analytics)
}
