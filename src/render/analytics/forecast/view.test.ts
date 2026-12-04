// @vitest-environment node
// Forecasts, clusters and box plots on fixtures/orders.csv end to end: compile → DuckDB →
// assemble → prepareView → scene → overlay. Expected numbers come from statsmodels and
// scikit-learn (reference/expected.ts) and from SQL run here, never from this module.
import { assemble } from '../../../compiler/index.ts';
import { openOrders } from '../../../compiler/duckdbTesting.ts';
import { compileOk } from '../../../compiler/testing.ts';
import { ordersDataSource, ordersSheet } from '../../../spec/examples/orders.ts';
import type { AnalyticsItem, MarksLayer, Pill, Sheet } from '../../../spec/index.ts';
import { fromPaneGrid } from '../../compiled.ts';
import { buildScene } from '../../scene.ts';
import { testTheme } from '../../testing.ts';
import type { Scene } from '../../types.ts';
import { analyticsOverlay, prepareView } from '../index.ts';
import {
    ACTUAL,
    CLUSTER_COLUMN,
    ESTIMATE,
    FORECAST_COLUMN,
    modelsOf,
    type ForecastItem,
} from './index.ts';
import { fitEts, forecastEts } from './ets.ts';
import { reference } from './reference/expected.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});
afterAll(() => db?.close());

function draw(sheet: Sheet) {
    const compiled = compileOk(sheet, ordersDataSource);
    const rows = db.run(compiled.sql!);
    const grid = assemble(compiled, rows);
    const prepared = prepareView({
        sheet,
        input: fromPaneGrid(grid, compiled.paneLayout),
        compiled,
        grid,
        totalRows: null,
        parameters: [],
    });
    const { input } = prepared;
    const built = buildScene(input.layout, input.rows, input.encoding, {
        theme: testTheme,
        size: { width: 960, height: 640 },
    });
    const scene: Scene = analyticsOverlay(prepared.analytics)(built, testTheme);
    // The query column of a field
    const column = (field: string) => compiled.plan.columns.find((c) => c.field === field)!.name;
    return { prepared, scene, column };
}

const month: Pill = {
    id: 'p1',
    field: 'order_date',
    kind: 'continuous',
    date: { mode: 'trunc', level: 'month' },
};
const sales: Pill = { id: 'p2', field: 'sales', aggregation: 'sum' };

function forecast(changes: Partial<ForecastItem> = {}): ForecastItem {
    return {
        kind: 'forecast',
        id: 'a1',
        length: { mode: 'auto' },
        model: { mode: 'auto' },
        ignoreLast: 0,
        fillMissingWithZero: false,
        predictionInterval: 0.95,
        ...changes,
    };
}

const layer = (
    markType: MarksLayer['markType'],
    encodings: Partial<MarksLayer['encodings']> = {},
) => [
    {
        id: 'l1',
        markType,
        encodings: { label: [], detail: [], tooltip: [], ...encodings },
    },
];

function salesByMonth(analytics: AnalyticsItem[], extra: Partial<Sheet> = {}): Sheet {
    return ordersSheet('s1', 'Forecast', {
        columns: [month],
        rows: [sales],
        analytics,
        ...extra,
    });
}

describe('forecast', () => {
    it('continues monthly sales for a year with the model statsmodels ranks best', () => {
        const { prepared, scene, column } = draw(salesByMonth([forecast()]));
        const { input, analytics } = prepared;
        const [group] = analytics.models!.forecasts;
        expect(analytics.models!.forecasts).toHaveLength(1);

        // The actual months are the ones the reference fitted
        const actual = input.rows.filter((r) => r[FORECAST_COLUMN] === ACTUAL);
        expect(actual.map((r) => r[column('sales')])).toEqual(reference.orders.values);

        // Multiplicative season, the lowest AIC of the six (reference: 345.45)
        expect(group.model.code).toBe('ANM');
        expect(group.model.period).toBe(12);
        expect(group.quality.aic).toBeLessThanOrEqual(reference.orders.ets.ANM.aic + 1e-6);
        expect(group.points).toHaveLength(12);
        group.points.forEach((p, i) => {
            expect(p.value).toBeCloseTo(reference.orders.ets.ANM.forecast[i], 0);
            expect(p.low!).toBeLessThan(p.value);
            expect(p.high!).toBeGreaterThan(p.value);
        });

        // Estimate rows: January to December 2025, after the last order month
        const estimates = group.points.map((p) => input.rows[p.row]);
        expect(estimates.map((r) => r[FORECAST_COLUMN])).toEqual(new Array(12).fill(ESTIMATE));
        const dateColumn = input.layout.axes.find((a) => a.orientation === 'x')!.field;
        expect(estimates.map((r) => r[dateColumn])).toEqual(
            Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`),
        );
        // The date axis runs to the last estimate
        expect(input.layout.axes.find((a) => a.orientation === 'x')!.domain[1]).toBe('2025-12-01');
        // The value axis holds the whole interval
        const [, top] = input.layout.axes.find((a) => a.orientation === 'y')!.domain as number[];
        expect(top).toBeGreaterThanOrEqual(Math.max(...group.points.map((p) => p.high!)));

        // Color: Actual and Estimate; every month is a mark, the estimates say their interval
        expect(input.encoding.color).toMatchObject({ field: FORECAST_COLUMN, type: 'discrete' });
        expect(scene.marks).toHaveLength(36);
        expect(scene.legends[0].entries.map((e) => e.label)).toEqual([ACTUAL, ESTIMATE]);
        const estimateMarks = scene.marks.filter(
            (m) => input.rows[m.row][FORECAST_COLUMN] === ESTIMATE,
        );
        expect(new Set(estimateMarks.map((m) => m.color)).size).toBe(1);
        expect(estimateMarks[0].color).not.toBe(scene.marks[0].color);
        expect(estimateMarks[0].tooltip.rows.at(-1)!.label).toBe('95% interval');

        // Describe: every model tried with its AIC
        expect(group.model.tried.map((t) => t.code)).toEqual([
            'ANN',
            'ANA',
            'ANM',
            'AAN',
            'AAA',
            'AAM',
        ]);
        expect(modelsOf(input.rows)?.forecasts[0]).toBe(group);
    });

    it('drops the last periods it is told to ignore, from the model and the view', () => {
        const { prepared } = draw(salesByMonth([forecast({ ignoreLast: 2 })]));
        const [group] = prepared.analytics.models!.forecasts;
        const { input } = prepared;
        const shown = input.layout.panes[0].marks;
        const actual = [...shown].filter((m) => input.rows[m][FORECAST_COLUMN] === ACTUAL);
        expect(actual).toHaveLength(22);
        // 22 months can't hold two seasons and the heuristic's 10 points: no season
        expect(group.model.code[2]).toBe('N');
        expect(group.ignored).toBe(2);
        // The estimates cover the ignored months and a year more
        expect(group.points).toHaveLength(14);
        const dateColumn = input.layout.axes.find((a) => a.orientation === 'x')!.field;
        expect(input.rows[group.points[0].row][dateColumn]).toBe('2024-11-01');
    });

    it('forecasts exactly the periods asked for, at the interval asked for', () => {
        const { prepared } = draw(
            salesByMonth([
                forecast({ length: { mode: 'exact', periods: 3 }, predictionInterval: 0.9 }),
            ]),
        );
        const [group] = prepared.analytics.models!.forecasts;
        expect(group.points).toHaveLength(3);
        expect(group.level).toBe(0.9);
    });

    it('fits the custom model it is given, and says why when the data is too short', () => {
        const custom = draw(
            salesByMonth([
                forecast({ model: { mode: 'custom', trend: 'additive', season: 'none' } }),
            ]),
        ).prepared.analytics;
        expect(custom.models!.forecasts[0].model.code).toBe('AAN');

        const short = draw(
            salesByMonth([
                forecast({
                    ignoreLast: 6,
                    model: { mode: 'custom', trend: 'none', season: 'additive' },
                }),
            ]),
        ).prepared.analytics;
        expect(short.models!.forecasts).toHaveLength(0);
        expect(short.warnings).toEqual([
            'The forecast model holt-winters, no trend, additive season of 12 a season of 12 needs at least 24 values, has 18',
        ]);
    });

    it('needs five periods: two years of orders are not enough', () => {
        const year: Pill = { ...month, date: { mode: 'trunc', level: 'year' } };
        const { prepared } = draw(salesByMonth([forecast()], { columns: [year] }));
        expect(prepared.analytics.models!.forecasts).toHaveLength(0);
        expect(prepared.analytics.warnings).toEqual([
            'The forecast needs at least 5 periods of data; a series here has 2',
        ]);
    });

    it('needs a date cut to a level across', () => {
        const { prepared } = draw(
            ordersSheet('s1', 'Bars', {
                columns: [{ id: 'p1', field: 'region' }],
                rows: [sales],
                analytics: [forecast()],
            }),
        );
        expect(prepared.analytics.warnings).toEqual([
            'The forecast needs a continuous date across and a measure up',
        ]);
    });

    it('fills weeks without orders, with zeros when asked', () => {
        const week: Pill = { ...month, date: { mode: 'trunc', level: 'week' } };
        const simple = { mode: 'custom', trend: 'none', season: 'none' } as const;
        const between = draw(salesByMonth([forecast({ model: simple })], { columns: [week] }))
            .prepared.analytics;
        const zeros = draw(
            salesByMonth([forecast({ model: simple, fillMissingWithZero: true })], {
                columns: [week],
            }),
        ).prepared.analytics;
        const [a] = between.models!.forecasts;
        const [b] = zeros.models!.forecasts;
        expect(a.filled).toBeGreaterThan(0);
        expect(b.filled).toBe(a.filled);
        expect(a.quality.n).toBe(b.quality.n);
        expect(b.points[0].value).not.toBeCloseTo(a.points[0].value, 3);

        // The zero-filled weeks, built in SQL, give the same simple smoothing
        const weeks = db
            .run(
                `WITH w AS (SELECT CAST(date_trunc('week', order_date) AS DATE) AS wk,
                                   sum(sales) AS s FROM dsv_orders GROUP BY 1),
                      g AS (SELECT CAST(unnest(generate_series(
                                (SELECT min(wk) FROM w)::TIMESTAMP,
                                (SELECT max(wk) FROM w)::TIMESTAMP, INTERVAL 7 DAY)) AS DATE) AS wk)
                 SELECT coalesce(s, 0) AS v FROM g LEFT JOIN w USING (wk) ORDER BY wk`,
            )
            .map((row) => Number(row.v));
        expect(weeks.filter((v) => v === 0)).toHaveLength(b.filled);
        const fit = fitEts(weeks, { trend: 'none', season: 'none', period: 1 })!;
        expect(b.points[0].value).toBeCloseTo(forecastEts(fit, 1, null)[0].value, 4);
    });

    it('forecasts each colour on its own and keeps the colour, with a marker', () => {
        const region: Pill = { id: 'p3', field: 'segment' };
        const { prepared, scene } = draw(
            salesByMonth([forecast({ length: { mode: 'exact', periods: 4 } })], {
                layers: layer('line', { color: region }),
            }),
        );
        // Segments whose orders span five months or more; the others are too short
        const segments = Number(
            Object.values(
                db.run(`SELECT count(*) FROM (SELECT segment,
                    date_diff('month', min(order_date), max(order_date)) + 1 AS span
                    FROM (SELECT segment, date_trunc('month', order_date) AS order_date
                          FROM dsv_orders) GROUP BY segment) WHERE span >= 5`)[0],
            )[0],
        );
        const all = db.run('SELECT DISTINCT segment FROM dsv_orders').length;
        expect(segments).toBeLessThan(all);
        expect(prepared.analytics.warnings).toEqual([
            'The forecast needs at least 5 periods of data; a series here has 1',
        ]);
        const { forecasts } = prepared.analytics.models!;
        expect(forecasts).toHaveLength(segments);
        expect(new Set(forecasts.map((f) => f.series)).size).toBe(segments);
        expect(prepared.input.encoding.color?.field).not.toBe(FORECAST_COLUMN);
        expect(prepared.input.encoding.tooltip).toContain(FORECAST_COLUMN);
        // A ring on each estimate point
        const rings = scene.over.filter((n) => n.type === 'circle');
        expect(rings).toHaveLength(segments * 4);
    });
});

describe('clusters', () => {
    const scatter = (analytics: AnalyticsItem[], extra: Partial<Sheet> = {}) =>
        ordersSheet('s1', 'Scatter', {
            columns: [{ id: 'p1', field: 'sales', aggregation: 'sum' }],
            rows: [{ id: 'p2', field: 'profit', aggregation: 'sum' }],
            layers: layer('circle', { detail: [{ id: 'p3', field: 'customer_name' }] }),
            analytics,
            ...extra,
        });
    const cluster = (clusters: 'auto' | number = 'auto'): AnalyticsItem => ({
        kind: 'cluster',
        id: 'a1',
        clusters,
        variables: ['sales', 'profit'],
    });

    it('groups customers by sales and profit like scikit-learn, on Color', () => {
        const { prepared, scene, column } = draw(scatter([cluster()]));
        const { input, analytics } = prepared;
        const summary = analytics.models!.clusters!;
        expect(summary.k).toBe(2);
        expect(summary.auto).toBe(true);
        expect(summary.variables.map((v) => v.caption)).toEqual(['SUM(Sales)', 'SUM(Profit)']);

        // Same partition as scikit-learn's k = 2
        const customerColumn = column('customer_name');
        const expected = new Map<string, string>();
        reference.customers.names.forEach((name, i) =>
            expected.set(name, String(reference.customers.kmeans.labels['2'][i])),
        );
        const pairs = new Set(
            input.rows.map(
                (r) => `${r[CLUSTER_COLUMN]}|${expected.get(String(r[customerColumn]))}`,
            ),
        );
        expect(pairs.size).toBe(2);

        // Sizes and sums of squares
        expect(summary.clusters.map((c) => c.size).sort()).toEqual([5, 7]);
        expect(summary.between + summary.within).toBeCloseTo(summary.total, 9);
        expect(summary.total).toBeCloseTo(2 * 12, 9);
        const ch = summary.between / 1 / (summary.within / 10);
        expect(ch).toBeCloseTo(reference.customers.kmeans.ch['2'], 9);

        // Centres in the variables' own units: the mean of each cluster's customers
        const big = summary.clusters.find((c) => c.size === 5)!;
        const sql = `SELECT avg(s), avg(p) FROM (SELECT customer_name, sum(sales) s, sum(profit) p
            FROM dsv_orders GROUP BY ALL) WHERE customer_name IN
            ('Anna de Vries', 'Dmitri Volkov', 'Hiro Tanaka', 'Jonas Müller', 'Mateo Alvarez')`;
        const [row] = db.run(sql);
        const [s, p] = Object.values(row).map(Number);
        expect(big.centre[0]).toBeCloseTo(s, 6);
        expect(big.centre[1]).toBeCloseTo(p, 6);

        // Two colours, a Clusters legend
        expect(input.encoding.color).toMatchObject({ field: CLUSTER_COLUMN, type: 'discrete' });
        expect(new Set(scene.marks.map((m) => m.color)).size).toBe(2);
        expect(scene.legends[0]).toMatchObject({ title: 'Clusters' });
        expect(scene.legends[0].entries.map((e) => e.label)).toEqual(['Cluster 1', 'Cluster 2']);
    });

    it('takes the number of clusters it is given', () => {
        const { prepared } = draw(scatter([cluster(3)]));
        const summary = prepared.analytics.models!.clusters!;
        expect(summary.k).toBe(3);
        expect(summary.within).toBeCloseTo(reference.customers.kmeans.inertia['3'], 9);
    });

    it('says when there are too few marks', () => {
        const { prepared } = draw(scatter([cluster(20)]));
        expect(prepared.analytics.models!.clusters).toBeNull();
        expect(prepared.analytics.warnings).toEqual([
            'Clusters: 20 clusters need at least 20 marks; the view has 12',
        ]);
    });
});

describe('box plots', () => {
    it('draws the quartiles of each region’s customers', () => {
        const sheet = ordersSheet('s1', 'Box', {
            columns: [{ id: 'p1', field: 'region' }],
            rows: [sales],
            layers: layer('circle', { detail: [{ id: 'p3', field: 'customer_name' }] }),
            analytics: [
                {
                    kind: 'boxPlot',
                    id: 'a1',
                    scope: 'pane',
                    axisPillId: 'p2',
                    whiskers: 'iqr',
                    hideUnderlyingMarks: true,
                },
            ],
        });
        const { prepared, scene } = draw(sheet);
        const boxes = prepared.analytics.models!.boxes;
        const regions = db.run(`SELECT region,
                quantile_cont(s, 0.25) q1, quantile_cont(s, 0.5) q2, quantile_cont(s, 0.75) q3
            FROM (SELECT region, customer_name, sum(sales) s FROM dsv_orders GROUP BY ALL)
            GROUP BY region ORDER BY region`);
        expect(boxes).toHaveLength(regions.length);
        for (const box of boxes) {
            const region = prepared.input.rows[box.marks[0]];
            const want = regions.find((r) => Object.values(region).includes(r.region))!;
            expect(box.stats.q1).toBeCloseTo(Number(want.q1), 6);
            expect(box.stats.median).toBeCloseTo(Number(want.q2), 6);
            expect(box.stats.q3).toBeCloseTo(Number(want.q3), 6);
        }
        // Hidden marks: only outliers keep their glyph
        const outliers = new Set(boxes.flatMap((b) => b.outliers));
        for (const mark of scene.marks) expect(Boolean(mark.shape)).toBe(outliers.has(mark.row));
    });
});
