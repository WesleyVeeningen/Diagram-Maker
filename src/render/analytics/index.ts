// render/analytics (#29): totals, reference lines, bands, distributions and trend lines.
//
//   assemble → fromPaneGrid → prepareView: totals placed, analytics computed, axes widened
//   buildScene → analyticsOverlay(result): fills under the marks, lines over them
import type { PaneGrid, PaneLayout as CompiledLayout, QueryPlan } from '../../compiler/index.ts';
import type { Parameter, Sheet } from '../../spec/index.ts';
import type { RenderInput } from '../compiled.ts';
import type { ChartTheme, Row, Scene } from '../types.ts';
import { computeAnalytics, widenForAnalytics, type AnalyticsResult } from './compute.ts';
import { drawAnalytics } from './draw.ts';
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

// Totals into the grid, then the analytics items over the marks and totals, then axes
// grown to show every reference value
export function prepareView(options: PrepareInput): PreparedView {
    const input = withTotals({
        input: options.input,
        compiled: options.compiled,
        grid: options.grid,
        totals: options.sheet.totals,
        totalRows: options.totalRows,
    });
    const analytics = computeAnalytics({
        sheet: options.sheet,
        input,
        compiled: options.compiled,
        totalRows: options.totalRows,
        parameters: options.parameters,
        parameterValue: options.parameterValue,
    });
    return { input: { ...input, layout: widenForAnalytics(input.layout, analytics) }, analytics };
}

// What createChart's render takes to draw the analytics over each scene it builds
export function analyticsOverlay(result: AnalyticsResult) {
    return (scene: Scene, theme: ChartTheme) => drawAnalytics(scene, result, theme);
}
