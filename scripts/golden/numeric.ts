// fixtures/golden/numeric: table calcs, regressions, forecasts, clusters, box plot and
// distribution statistics, on fixed inputs. Numbers are written as JSON writes them (the
// shortest text that reads back to the same double); the Mac tests compare within a tolerance.
import { evaluateTableCalc } from '../../src/calc/table-calcs/evaluate.ts';
import { quickExpression } from '../../src/calc/table-calcs/quick.ts';
import type { ResolvedTableCalc, TcExpr } from '../../src/calc/table-calcs/types.ts';
import { fitTrend, type TrendModel } from '../../src/render/analytics/regression.ts';
import * as stats from '../../src/render/analytics/stats.ts';
import { boxStats } from '../../src/render/analytics/forecast/boxplot.ts';
import {
    candidates,
    fitEts,
    forecastEts,
    selectModel,
    type EtsModel,
} from '../../src/render/analytics/forecast/ets.ts';
import { autoKMeans, kMeans, standardise } from '../../src/render/analytics/forecast/kmeans.ts';
import type { QuickTableCalc } from '../../src/spec/index.ts';
import { plain } from './canonical.ts';
import type { Files } from './io.ts';

// Month, sales: eight marks in two regions, with a tie and a null
const marks = [
    { region: 'East', month: '2024-01', sales: 100 },
    { region: 'East', month: '2024-02', sales: 250 },
    { region: 'East', month: '2024-03', sales: 250 },
    { region: 'East', month: '2024-04', sales: null },
    { region: 'West', month: '2024-01', sales: 40 },
    { region: 'West', month: '2024-02', sales: 10 },
    { region: 'West', month: '2024-03', sales: 90 },
    { region: 'West', month: '2024-04', sales: 60.5 },
];

const quickCalcs: Record<string, QuickTableCalc> = {
    'running-total-sum': { type: 'runningTotal', aggregation: 'sum' },
    'running-total-avg': { type: 'runningTotal', aggregation: 'avg' },
    'running-total-min': { type: 'runningTotal', aggregation: 'min' },
    'running-total-max': { type: 'runningTotal', aggregation: 'max' },
    'difference-previous': { type: 'difference', relativeTo: 'previous' },
    'difference-next': { type: 'difference', relativeTo: 'next' },
    'difference-first': { type: 'difference', relativeTo: 'first' },
    'difference-last': { type: 'difference', relativeTo: 'last' },
    'percent-difference-previous': { type: 'percentDifference', relativeTo: 'previous' },
    'percent-difference-first': { type: 'percentDifference', relativeTo: 'first' },
    'percent-of-total': { type: 'percentOfTotal' },
    'rank-competition-desc': { type: 'rank', direction: 'desc', variant: 'competition' },
    'rank-modified-desc': { type: 'rank', direction: 'desc', variant: 'modified' },
    'rank-dense-asc': { type: 'rank', direction: 'asc', variant: 'dense' },
    'rank-unique-desc': { type: 'rank', direction: 'desc', variant: 'unique' },
    'percentile-asc': { type: 'percentile', direction: 'asc' },
    'percentile-desc': { type: 'percentile', direction: 'desc' },
    'moving-sum': {
        type: 'movingCalc',
        aggregation: 'sum',
        previous: 1,
        next: 1,
        includeCurrent: true,
    },
    'moving-avg-trailing': {
        type: 'movingCalc',
        aggregation: 'avg',
        previous: 2,
        next: 0,
        includeCurrent: true,
    },
    'moving-max-excluding-current': {
        type: 'movingCalc',
        aggregation: 'max',
        previous: 1,
        next: 1,
        includeCurrent: false,
    },
    'moving-min': {
        type: 'movingCalc',
        aggregation: 'min',
        previous: 3,
        next: 3,
        includeCurrent: true,
    },
};

const column = (name: string): TcExpr => ({ op: 'column', column: name });

function tableCalcs() {
    const result: Record<string, unknown> = {};
    for (const [name, quick] of Object.entries(quickCalcs)) {
        for (const partitioned of [false, true]) {
            const calc: ResolvedTableCalc = {
                column: 'out',
                expr: quickExpression(quick, column('sales')),
                partitionBy: partitioned ? ['region'] : [],
                orderBy: [{ column: 'month', direction: 'asc' }],
            };
            result[`${name}${partitioned ? '-by-region' : ''}`] = {
                quick,
                calc,
                marks: evaluateTableCalc(marks, calc),
            };
        }
    }
    return result;
}

// Libm differs in the last bits between platforms, so inputs made with ** are rounded here
// and fitted numbers are rounded to 9 significant digits below
const round = (value: number, digits: number) => Number(value.toFixed(digits));

const lines = {
    linear: Array.from({ length: 10 }, (_, i) => ({
        x: i,
        y: 3 + 2 * i + [0.5, -0.4, 0.1, 0.9, -0.7, 0.2, -0.3, 0.6, -0.1, 0.4][i],
    })),
    curved: Array.from({ length: 12 }, (_, i) => ({
        x: i + 1,
        y: 2 * (i + 1) ** 2 - 3 * (i + 1) + 5 + (i % 3),
    })),
    growth: Array.from({ length: 10 }, (_, i) => ({
        x: i,
        y: round(4 * 1.3 ** i + (i % 2) * 0.2, 6),
    })),
    power: Array.from({ length: 10 }, (_, i) => ({ x: i + 1, y: round(3 * (i + 1) ** 1.5, 6) })),
    'with-nonpositive': [
        { x: -1, y: 2 },
        { x: 0, y: 1 },
        { x: 1, y: 3 },
        { x: 2, y: 5 },
        { x: 3, y: 4 },
        { x: 4, y: -1 },
        { x: 5, y: 8 },
    ],
    'two-points': [
        { x: 1, y: 1 },
        { x: 2, y: 3 },
    ],
    'one-point': [{ x: 1, y: 1 }],
    'vertical-line': [
        { x: 2, y: 1 },
        { x: 2, y: 3 },
        { x: 2, y: 5 },
    ],
};

const models: TrendModel[] = [
    { type: 'linear' },
    { type: 'linear', forceZeroIntercept: true },
    { type: 'logarithmic' },
    { type: 'exponential' },
    { type: 'power' },
    { type: 'polynomial', degree: 2 },
    { type: 'polynomial', degree: 3 },
];

function regressions() {
    return Object.entries(lines).flatMap(([data, points]) =>
        models.map((model) => ({ data, points, model, fit: fitTrend(points, model) })),
    );
}

const monthly = [
    112, 118, 132, 129, 121, 135, 148, 148, 136, 119, 104, 118, 115, 126, 141, 135, 125, 149, 170,
    170, 158, 133, 114, 140,
];
const flat = [5, 7, 4, 6, 5, 8, 6, 5, 7, 6];

function forecasts() {
    const result: unknown[] = [];
    const series = {
        monthly,
        flat,
        short: [1, 2, 3, 4, 5, 6],
        'with-zero': [3, 0, 4, 2, 5, 1, 6, 2],
    };
    const fixed: EtsModel[] = [
        { trend: 'none', season: 'none', period: 1 },
        { trend: 'additive', season: 'none', period: 1 },
        { trend: 'multiplicative', season: 'none', period: 1 },
        { trend: 'additive', season: 'additive', period: 12 },
        { trend: 'none', season: 'multiplicative', period: 12 },
    ];
    for (const [name, values] of Object.entries(series)) {
        for (const model of fixed) {
            const fit = fitEts(values, model);
            result.push({
                series: name,
                values,
                model,
                fit,
                forecast: fit ? forecastEts(fit, 6, 0.95) : null,
                forecastNoInterval: fit ? forecastEts(fit, 3, null) : null,
            });
        }
        for (const withSeason of [false, true]) {
            const period = name === 'monthly' ? 12 : 4;
            const { best, tried } = selectModel(values, candidates(period, withSeason));
            result.push({
                series: name,
                values,
                selection: { withSeason, period },
                best: best?.model ?? null,
                tried: tried.map((t) => ({
                    model: t.model,
                    aic: t.fit?.aic ?? null,
                    reason: t.reason ?? null,
                })),
            });
        }
    }
    return result;
}

const points = [
    [1, 2],
    [1.5, 1.8],
    [1.2, 2.2],
    [0.9, 1.9],
    [8, 8.5],
    [8.2, 7.9],
    [7.7, 8.1],
    [8.4, 8.8],
    [4, 14],
    [4.4, 13.5],
    [3.8, 14.6],
    [4.1, 13.9],
];

function clusters() {
    const standardised = standardise(points);
    return {
        points,
        standardised,
        fixed: [2, 3, 4].map((k) => ({ k, result: kMeans(points, k) })),
        auto: autoKMeans(points),
        identical: kMeans(
            [
                [1, 1],
                [1, 1],
                [1, 1],
                [1, 1],
            ],
            2,
        ),
    };
}

const samples: Record<string, number[]> = {
    plain: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    outlier: [10, 12, 11, 13, 12, 11, 10, 90],
    single: [42],
    pair: [1, 2],
    duplicates: [5, 5, 5, 5],
    unsorted: [9, 1, 8, 2, 7, 3, 6, 4, 5],
    negative: [-5, -1.5, 0, 2.25, 8],
};

function distributions() {
    return Object.entries(samples).map(([name, values]) => ({
        sample: name,
        values,
        box: { iqr: boxStats(values, 'iqr'), extent: boxStats(values, 'extent') },
        sum: stats.sum(values),
        mean: stats.mean(values),
        median: stats.median(values),
        min: stats.min(values),
        max: stats.max(values),
        stddevSample: values.length > 1 ? stats.stddev(values, true) : null,
        stddevPopulation: stats.stddev(values, false),
        quantiles: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((p) => ({
            p,
            value: stats.quantile(values, p),
        })),
        meanInterval: [0.9, 0.95, 0.99].map((level) => ({
            level,
            interval: stats.meanInterval(values, level),
        })),
        medianInterval: [0.95].map((level) => ({
            level,
            interval: stats.medianInterval(values, level),
        })),
    }));
}

function distributionFunctions() {
    return {
        logGamma: [0.5, 1, 2, 3.5, 10, 100].map((x) => ({ x, value: stats.logGamma(x) })),
        studentTCdf: [
            [0, 5],
            [1, 5],
            [-2.5, 10],
            [3, 2],
            [1.96, 1000],
        ].map(([t, df]) => ({ t, df, value: stats.studentTCdf(t, df) })),
        studentTQuantile: [
            [0.975, 5],
            [0.95, 10],
            [0.995, 2],
            [0.9, 100],
        ].map(([p, df]) => ({ p, df, value: stats.studentTQuantile(p, df) })),
        fSurvival: [
            [1, 2, 10],
            [3.5, 4, 20],
            [10, 1, 5],
        ].map(([f, d1, d2]) => ({ f, d1, d2, value: stats.fSurvival(f, d1, d2) })),
        incompleteBeta: [
            [0.5, 2, 3],
            [0.1, 1, 1],
            [0.9, 5, 0.5],
        ].map(([x, a, b]) => ({ x, a, b, value: stats.incompleteBeta(x, a, b) })),
    };
}

// Every number to 9 significant digits: the Mac tests compare within a tolerance anyway
function significant(value: unknown): unknown {
    if (typeof value === 'number') return Number(value.toPrecision(9));
    if (Array.isArray(value)) return value.map(significant);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, significant(v)]));
    }
    return value;
}

export function writeNumeric(files: Files) {
    files.json('golden/numeric/table-calcs.json', {
        description:
            'Quick table calcs on fixed marks. `calc` is what compile() plans; evaluateTableCalc writes `out`.',
        orderedBy: 'month ascending',
        results: plain(tableCalcs()),
    });
    files.json('golden/numeric/regressions.json', { cases: significant(plain(regressions())) });
    files.json('golden/numeric/forecasts.json', { cases: plain(forecasts()) });
    files.json('golden/numeric/clusters.json', plain(clusters()));
    files.json('golden/numeric/distributions.json', { cases: plain(distributions()) });
    files.json('golden/numeric/special-functions.json', plain(distributionFunctions()));
}
