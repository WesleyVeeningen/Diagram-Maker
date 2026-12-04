// render/analytics (#29): totals, reference lines, bands, distributions and trend lines.
// forecast/ (#34): forecasts, clusters and box plots.
//
//   assemble → fromPaneGrid → prepareView: totals placed, clusters on Color, analytics
//   computed, forecast estimates added, axes widened
//   buildScene → analyticsOverlay(result): fills under the marks, lines over them
import type { PaneGrid, PaneLayout as CompiledLayout, QueryPlan } from '../../compiler/index.ts';
import type { Parameter, Sheet } from '../../spec/index.ts';
import type { RenderInput } from '../compiled.ts';
import type { ChartTheme, Row, Scene } from '../types.ts';
import { computeAnalytics, widenForAnalytics, type AnalyticsResult } from './compute.ts';
import { drawAnalytics } from './draw.ts';
import {
    FORECAST_COLUMN,
    noModels,
    rememberModels,
    withClusters,
    withForecast,
} from './forecast/index.ts';
import { withTotals } from './totals.ts';

export {
    axisPill,
    computationLabels,
    computeAnalytics,
    defaultParameterValue,
    formatPValue,
    widenForAnalytics,
    type AnalyticsGroup,
    type AnalyticsInput,
    type AnalyticsResult,
    type Computation,
    type ReferenceGroup,
    type TrendGroup,
} from './compute.ts';
export { drawAnalytics, hitAnnotation } from './draw.ts';
export * as models from './forecast/index.ts';
export { fitTrend, type TrendFit, type TrendModel, type TrendModelType } from './regression.ts';
export * as stats from './stats.ts';
export {
    GRAND_TOTAL_LABEL,
    SUBTOTAL_LABEL,
    TOTAL_COLUMN,
    totalsStep,
    withTotals,
    type TotalsInput,
} from './totals.ts';

export interface PrepareInput {
    sheet: Sheet;
    input: RenderInput;
    compiled: { paneLayout: CompiledLayout; plan: QueryPlan };
    grid: Pick<PaneGrid, 'pages' | 'page'>;
    // Rows of the totals query, null when the view asked for none
    totalRows: readonly Row[] | null;
    parameters: Parameter[];
    parameterValue?: (parameter: Parameter) => number | null;
}

export interface PreparedView {
    input: RenderInput;
    analytics: AnalyticsResult;
}

// Totals into the grid, clusters on Color, then the analytics items over the marks and
// totals, then the forecast past them, then axes grown to show every reference value.
// Reference lines and trend lines see the actual marks, not the estimates.
export function prepareView(options: PrepareInput): PreparedView {
    const { sheet, compiled } = options;
    const totalled = withTotals({
        input: options.input,
        compiled,
        grid: options.grid,
        totals: sheet.totals,
        totalRows: options.totalRows,
    });
    const clustered = withClusters({ sheet, input: totalled, compiled });
    const computed = computeAnalytics({
        sheet,
        input: clustered.input,
        compiled,
        totalRows: options.totalRows,
        parameters: options.parameters,
        parameterValue: options.parameterValue,
    });
    const forecast = withForecast({ sheet, input: clustered.input, compiled });
    const input = forecast.input;
    const modelled = sheet.analytics.some(
        (item) => item.kind === 'forecast' || item.kind === 'cluster' || item.kind === 'boxPlot',
    );
    const analytics: AnalyticsResult = modelled
        ? {
              ...computed,
              warnings: [...clustered.warnings, ...computed.warnings, ...forecast.warnings],
              models: {
                  ...(computed.models ?? noModels()),
                  forecasts: forecast.groups,
                  forecastOnColor: input.encoding.color?.field === FORECAST_COLUMN,
                  clusters: clustered.summary,
                  warnings: [...clustered.warnings, ...forecast.warnings],
              },
          }
        : computed;
    if (analytics.models) rememberModels(input.rows, analytics.models);
    return { input: { ...input, layout: widenForAnalytics(input.layout, analytics) }, analytics };
}

// What createChart's render takes to draw the analytics over each scene it builds
export function analyticsOverlay(result: AnalyticsResult) {
    return (scene: Scene, theme: ChartTheme) => drawAnalytics(scene, result, theme);
}
