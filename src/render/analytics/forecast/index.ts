// render/analytics/forecast (#34): the Model items of the Analytics pane that change the
// marks themselves, plus box plots.
//
//   withClusters  k-means groups of the marks, on Color         (step 8)
//   withForecast  exponential smoothing estimates past the data (step 8)
//   boxGroup      quartiles and whiskers per scope group         (step 10, with the lines)
//   drawModels    interval bands, estimate markers, boxes
//
// The maths (ets.ts, kmeans.ts) is checked against statsmodels and scikit-learn; the
// numbers are in reference/expected.ts.
import type { Row } from '../../types.ts';
import type { BoxGroup } from './boxplot.ts';
import type { ClusterSummary } from './cluster.ts';
import type { ForecastGroup } from './forecast.ts';

export { boxGroup, boxStats, type BoxGroup, type BoxPlotItem, type BoxStats } from './boxplot.ts';
export {
    CLUSTER_CAPTION,
    CLUSTER_COLUMN,
    clusterLabel,
    withClusters,
    type ClusterItem,
    type ClusterSummary,
} from './cluster.ts';
export { drawModels } from './draw.ts';
export { modelName } from './ets.ts';
export {
    ACTUAL,
    ESTIMATE,
    FORECAST_CAPTION,
    FORECAST_COLUMN,
    FORECAST_HIGH_COLUMN,
    FORECAST_LOW_COLUMN,
    withForecast,
    type ForecastGroup,
    type ForecastItem,
    type ForecastPoint,
} from './forecast.ts';
export { maxAutoK, MAX_AUTO_K } from './kmeans.ts';

export interface ModelsResult {
    forecasts: ForecastGroup[];
    // Color shows Actual and Estimate
    forecastOnColor: boolean;
    clusters: ClusterSummary | null;
    boxes: BoxGroup[];
    // Why a forecast or clustering isn't drawn
    warnings: string[];
}

export const noModels = (): ModelsResult => ({
    forecasts: [],
    forecastOnColor: false,
    clusters: null,
    boxes: [],
    warnings: [],
});

// What the models of a prepared view found, by its rows, so an item's dialog can describe
// its forecast or clusters without running them again
const described = new WeakMap<readonly Row[], ModelsResult>();

export function rememberModels(rows: readonly Row[], models: ModelsResult) {
    described.set(rows, models);
}

export function modelsOf(rows: readonly Row[] | undefined): ModelsResult | undefined {
    return rows ? described.get(rows) : undefined;
}
