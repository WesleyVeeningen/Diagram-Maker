// @vitest-environment node
// Analytics and totals end to end on fixtures/orders.csv: compile → DuckDB → assemble →
// prepareView → scene. Every expected number comes from SQL written here by hand and run on
// the same DuckDB (regr_slope, quantile_cont, stddev_samp, ...), never from this module.
// The p-values were computed once with SciPy (stats.f.sf) and are written down below.
import { assemble, type Row } from '../../compiler/index.ts';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import { compileOk } from '../../compiler/testing.ts';
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { AnalyticsItem, Pill, Sheet } from '../../spec/index.ts';
import { fromPaneGrid } from '../compiled.ts';
import { buildScene } from '../scene.ts';
import { testTheme } from '../testing.ts';
import type { Scene } from '../types.ts';
import {
    analyticsOverlay,
    GRAND_TOTAL_LABEL,
    prepareView,
    SUBTOTAL_LABEL,
    TOTAL_COLUMN,
    totalsStep,
} from './index.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});
afterAll(() => db?.close());

// One number from a query
function scalar(sql: string): number {
    const [row] = db.run(sql);
    return Number(Object.values(row)[0]);
}

function draw(sheet: Sheet) {
    const compiled = compileOk(sheet, ordersDataSource);
    const rows = db.run(compiled.sql!);
    const step = totalsStep(compiled.plan);
    const totalRows = step?.sql ? db.run(step.sql) : null;
    const grid = assemble(compiled, rows);
    const prepared = prepareView({
        sheet,
        input: fromPaneGrid(grid, compiled.paneLayout),
        compiled,
        grid,
        totalRows,
        parameters: [],
    });
    const { input } = prepared;
    const built = buildScene(input.layout, input.rows, input.encoding, {
        theme: testTheme,
        size: { width: 960, height: 640 },
    });
    const scene: Scene = analyticsOverlay(prepared.analytics)(built, testTheme);
    return { compiled, prepared, scene, totalRows };
}

// The values each annotation of an item shows, in drawing order
function annotated(scene: Scene, item: string) {
    return (scene.annotations ?? []).filter((a) => a.item === item).map((a) => a.values);
}

const SALES = 'SELECT region, SUM(sales) AS s FROM dsv_orders GROUP BY ALL';

// Bars: Region across, SUM(Sales) up. One mark per region.
function barSheet(analytics: AnalyticsItem[]): Sheet {
    return ordersSheet('s1', 'Bars', {
        columns: [{ id: 'p1', field: 'region' }],
        rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
        analytics,
    });
}

const onSales = { scope: 'table' as const, axisPillId: 'p2' };
const salesValue = (computation: 'total' | 'sum' | 'min' | 'max' | 'avg' | 'median') => ({
    source: 'measure' as const,
    field: 'sales',
    aggregation: 'sum' as const,
    computation,
});

describe('reference lines', () => {
    it('draws average, median, min, max, sum, total and constant lines at the SQL values', () => {
        const computations = ['avg', 'median', 'min', 'max', 'sum', 'total'] as const;
        const items: AnalyticsItem[] = computations.map((computation, i) => ({
            kind: 'referenceLine',
            id: `a${i + 1}`,
            ...onSales,
            value: salesValue(computation),
            label: { mode: 'value' },
        }));
        items.push({
            kind: 'referenceLine',
            id: 'a9',
            ...onSales,
            value: { source: 'constant', value: 9000 },
            label: { mode: 'computation' },
        });
        const { scene } = draw(barSheet(items));

        const expected = {
            avg: scalar(`SELECT AVG(s) FROM (${SALES})`),
            median: scalar(`SELECT quantile_cont(s, 0.5) FROM (${SALES})`),
            min: scalar(`SELECT MIN(s) FROM (${SALES})`),
            max: scalar(`SELECT MAX(s) FROM (${SALES})`),
            sum: scalar(`SELECT SUM(s) FROM (${SALES})`),
            total: scalar('SELECT SUM(sales) FROM dsv_orders'),
        };
        computations.forEach((computation, i) => {
            const values = annotated(scene, `a${i + 1}`);
            // Table scope: one line, drawn across every pane on the axis
            expect(values.length).toBeGreaterThan(0);
            for (const v of values) expect(v[0]).toBeCloseTo(expected[computation], 6);
        });
        expect(annotated(scene, 'a9')[0]).toEqual([9000]);

        // The constant line is far above the data: the axis grows to show it
        const pane = scene.panes[0];
        expect(pane.y!.domain[1]).toBeGreaterThanOrEqual(9000);
        // And its label says what it is
        const labels = scene.over.filter((n) => n.type === 'text').map((n) => n.text);
        expect(labels).toContain('Constant');
    });

    it('Total re-aggregates the rows, so a Total of AVG(Discount) is not an average of averages', () => {
        const sheet = ordersSheet('s1', 'Avg discount', {
            columns: [{ id: 'p1', field: 'region' }],
            rows: [{ id: 'p2', field: 'discount', aggregation: 'avg' }],
            analytics: [
                {
                    kind: 'referenceLine',
                    id: 'a1',
                    scope: 'table',
                    axisPillId: 'p2',
                    value: {
                        source: 'measure',
                        field: 'discount',
                        aggregation: 'avg',
                        computation: 'total',
                    },
                    label: { mode: 'none' },
                },
            ],
        });
        const { scene } = draw(sheet);
        const total = scalar('SELECT AVG(discount) FROM dsv_orders');
        const averageOfAverages = scalar(
            'SELECT AVG(a) FROM (SELECT region, AVG(discount) a FROM dsv_orders GROUP BY ALL)',
        );
        expect(total).not.toBeCloseTo(averageOfAverages, 4);
        expect(annotated(scene, 'a1')[0][0]).toBeCloseTo(total, 9);
    });

    it('adds a 95% confidence interval around an average line', () => {
        const sheet = barSheet([
            {
                kind: 'referenceLine',
                id: 'a1',
                ...onSales,
                value: salesValue('avg'),
                label: { mode: 'none' },
                confidence: 0.95,
            },
        ]);
        const { scene } = draw(sheet);
        const [average, low, high] = annotated(scene, 'a1')[0];
        const n = scalar(`SELECT COUNT(*) FROM (${SALES})`);
        const sd = scalar(`SELECT stddev_samp(s) FROM (${SALES})`);
        // t(0.975, n - 1) for the 4 regions, from SciPy: stats.t.ppf(0.975, 3)
        expect(n).toBe(4);
        const half = (3.1824463052837078 * sd) / Math.sqrt(n);
        expect(low).toBeCloseTo(average - half, 6);
        expect(high).toBeCloseTo(average + half, 6);
    });

    it('computes per pane and per cell', () => {
        // Category across, SUM(Sales) up, a bar segment per Sub-Category: pane = category
        const paneSheet = ordersSheet('s1', 'Pane', {
            columns: [{ id: 'p1', field: 'category' }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            layers: [
                {
                    id: 'l1',
                    markType: 'bar',
                    encodings: {
                        label: [],
                        detail: [{ id: 'p3', field: 'sub_category' }],
                        tooltip: [],
                    },
                },
            ],
            analytics: [
                {
                    kind: 'referenceLine',
                    id: 'a1',
                    scope: 'pane',
                    axisPillId: 'p2',
                    value: salesValue('avg'),
                    label: { mode: 'none' },
                },
            ],
        });
        const expected = db.run(
            `SELECT category, AVG(s) AS a FROM (SELECT category, sub_category, SUM(sales) s
             FROM dsv_orders GROUP BY ALL) GROUP BY ALL ORDER BY category`,
        );
        const { scene } = draw(paneSheet);
        const lines = (scene.annotations ?? []).filter((a) => a.item === 'a1');
        expect(lines.map((a) => a.values[0])).toEqual(
            expected.map((row) => expect.closeTo(Number(row.a), 6)),
        );
        // One line per pane, each inside its own pane
        expect(new Set(lines.map((a) => a.pane)).size).toBe(expected.length);

        // Month as a continuous axis, SUM(Sales) up, Segment on Color: cell = one month
        const cellSheet = ordersSheet('s2', 'Cell', {
            columns: [
                {
                    id: 'p1',
                    field: 'order_date',
                    kind: 'continuous',
                    date: { mode: 'trunc', level: 'quarter' },
                },
            ],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            layers: [
                {
                    id: 'l1',
                    markType: 'bar',
                    encodings: {
                        color: { id: 'p3', field: 'segment' },
                        label: [],
                        detail: [],
                        tooltip: [],
                    },
                },
            ],
            analytics: [
                {
                    kind: 'referenceLine',
                    id: 'a1',
                    scope: 'cell',
                    axisPillId: 'p2',
                    value: salesValue('max'),
                    label: { mode: 'none' },
                },
            ],
        });
        const perQuarter = db.run(
            `SELECT q, MAX(s) AS m FROM (SELECT date_trunc('quarter', order_date) q, segment,
             SUM(sales) s FROM dsv_orders GROUP BY ALL) GROUP BY ALL ORDER BY q`,
        );
        const cells = draw(cellSheet).scene.annotations!.filter((a) => a.item === 'a1');
        expect(cells.map((a) => a.values[0]).sort((a, b) => a - b)).toEqual(
            perQuarter
                .map((row) => Number(row.m))
                .sort((a, b) => a - b)
                .map((m) => expect.closeTo(m, 6)),
        );
        // A cell line spans its bar, not the pane
        const paneWidth = draw(cellSheet).scene.panes[0].rect.width;
        const [x1, , x2] = (cells[0].hit as { points: number[] }).points;
        expect(x2 - x1).toBeLessThan(paneWidth / 2);
    });
});

describe('bands and distributions', () => {
    it('shades a reference band from the minimum to the maximum', () => {
        const { scene } = draw(
            barSheet([
                {
                    kind: 'referenceBand',
                    id: 'a1',
                    ...onSales,
                    from: salesValue('min'),
                    to: salesValue('max'),
                    label: { mode: 'none' },
                },
            ]),
        );
        expect(annotated(scene, 'a1')[0]).toEqual([
            expect.closeTo(scalar(`SELECT MIN(s) FROM (${SALES})`), 6),
            expect.closeTo(scalar(`SELECT MAX(s) FROM (${SALES})`), 6),
        ]);
    });

    it('cuts percentiles, quantiles, percentages and standard deviations', () => {
        const distribution = (
            id: string,
            d: Extract<AnalyticsItem, { kind: 'distributionBand' }>['distribution'],
        ): AnalyticsItem => ({
            kind: 'distributionBand',
            id,
            ...onSales,
            distribution: d,
            symmetric: false,
            label: { mode: 'value' },
        });
        const { scene } = draw(
            barSheet([
                distribution('a1', { type: 'percentiles', values: [90] }),
                distribution('a2', { type: 'percentiles', values: [25, 75] }),
                distribution('a3', { type: 'quantiles', tiles: 4 }),
                distribution('a4', {
                    type: 'percentages',
                    values: [60, 80],
                    of: salesValue('avg'),
                }),
                distribution('a5', { type: 'stdDev', factors: [-1, 1], sample: true }),
                distribution('a6', { type: 'stdDev', factors: [-2, 2], sample: false }),
            ]),
        );
        const q = (p: number) => scalar(`SELECT quantile_cont(s, ${p}) FROM (${SALES})`);
        const close = (values: number[]) => values.map((v) => expect.closeTo(v, 6));

        // A single percentile is a percentile line
        expect(annotated(scene, 'a1')[0]).toEqual(close([q(0.9)]));
        expect(annotated(scene, 'a2')[0]).toEqual(close([q(0.25), q(0.75)]));
        expect(annotated(scene, 'a3')[0]).toEqual(close([q(0.25), q(0.5), q(0.75)]));
        const average = scalar(`SELECT AVG(s) FROM (${SALES})`);
        expect(annotated(scene, 'a4')[0]).toEqual(close([0.6 * average, 0.8 * average]));
        const sample = scalar(`SELECT stddev_samp(s) FROM (${SALES})`);
        expect(annotated(scene, 'a5')[0]).toEqual(close([average - sample, average + sample]));
        const population = scalar(`SELECT stddev_pop(s) FROM (${SALES})`);
        expect(annotated(scene, 'a6')[0]).toEqual(
            close([average - 2 * population, average + 2 * population]),
        );
    });
});

describe('trend lines', () => {
    // A mark per Sub-Category: SUM(Sales) across, SUM(Quantity) up
    function scatter(model: Extract<AnalyticsItem, { kind: 'trendLine' }>['model']): Sheet {
        return ordersSheet('s1', 'Scatter', {
            columns: [{ id: 'p1', field: 'sales', aggregation: 'sum' }],
            rows: [{ id: 'p2', field: 'quantity', aggregation: 'sum' }],
            layers: [
                {
                    id: 'l1',
                    markType: 'circle',
                    encodings: {
                        label: [],
                        detail: [{ id: 'p3', field: 'sub_category' }],
                        tooltip: [],
                    },
                },
            ],
            analytics: [
                {
                    kind: 'trendLine',
                    id: 'a1',
                    model,
                    perColor: true,
                    confidenceBands: true,
                    forceZeroIntercept: false,
                },
            ],
        });
    }
    const POINTS = `SELECT sub_category, SUM(sales) AS x, SUM(quantity) AS y
        FROM dsv_orders GROUP BY ALL`;

    function stats(model: Parameters<typeof scatter>[0]) {
        const annotation = draw(scatter(model)).scene.annotations!.find((a) => a.item === 'a1');
        expect(annotation?.stats).toBeDefined();
        return annotation!.stats!;
    }

    function regression(y: string, x: string) {
        const [row] = db.run(
            `SELECT regr_slope(${y}, ${x}) AS slope, regr_intercept(${y}, ${x}) AS intercept,
             regr_r2(${y}, ${x}) AS r2, regr_count(${y}, ${x}) AS n FROM (${POINTS})`,
        );
        return {
            slope: Number(row.slope),
            intercept: Number(row.intercept),
            r2: Number(row.r2),
            n: Number(row.n),
        };
    }

    // [model, y, x, p-value from SciPy: stats.f.sf(F, 1, n - 2) on the transformed fit]
    const cases = [
        ['linear', 'y', 'x', 0.37135893692455074],
        ['logarithmic', 'y', 'ln(x)', 0.3563898704877019],
        ['exponential', 'ln(y)', 'x', 0.19419855702859715],
        ['power', 'ln(y)', 'ln(x)', 0.13885738975932335],
    ] as const;
    it.each(cases)('fits %s like regr_slope and regr_r2', (type, y, x, pValue) => {
        const expected = regression(y, x);
        const fit = stats({ type });
        expect(fit.n).toBe(expected.n);
        expect(fit.coefficients[0]).toBeCloseTo(expected.intercept, 8);
        expect(fit.coefficients[1]).toBeCloseTo(expected.slope, 10);
        expect(fit.rSquared).toBeCloseTo(expected.r2, 10);
        expect(fit.pValue).toBeCloseTo(pValue, 8);
    });

    it('fits a quadratic like the normal equations solved from DuckDB sums', () => {
        const [s] = db.run(
            `SELECT COUNT(*) n, SUM(x) x1, SUM(x^2) x2, SUM(x^3) x3, SUM(x^4) x4, SUM(y) y0,
             SUM(x*y) y1, SUM(x^2*y) y2, AVG(y) ybar FROM (${POINTS})`,
        );
        const v = Object.fromEntries(Object.entries(s).map(([k, n]) => [k, Number(n)]));
        // Cramer's rule on [[n x1 x2] [x1 x2 x3] [x2 x3 x4]] · c = [y0 y1 y2]
        const det = (m: number[][]) =>
            m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
            m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
            m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
        const a = [
            [v.n, v.x1, v.x2],
            [v.x1, v.x2, v.x3],
            [v.x2, v.x3, v.x4],
        ];
        const b = [v.y0, v.y1, v.y2];
        const solve = (column: number) =>
            det(a.map((row, i) => row.map((cell, j) => (j === column ? b[i] : cell)))) / det(a);
        const fit = stats({ type: 'polynomial', degree: 2 });
        expect(fit.coefficients[0]).toBeCloseTo(solve(0), 6);
        expect(fit.coefficients[1]).toBeCloseTo(solve(1), 9);
        expect(fit.coefficients[2]).toBeCloseTo(solve(2), 13);
        // stats.f.sf(F, 2, 7)
        expect(fit.pValue).toBeCloseTo(0.6143010750340752, 8);
    });

    it('shows R² and the p-value in the tooltip', () => {
        const annotation = draw(scatter({ type: 'linear' })).scene.annotations!.find(
            (a) => a.item === 'a1',
        )!;
        const rows = Object.fromEntries(annotation.tooltip.rows.map((r) => [r.label, r.value]));
        expect(annotation.tooltip.title).toBe('Linear trend');
        expect(rows['R-squared']).toBe(regression('y', 'x').r2.toFixed(4));
        expect(rows['p-value']).toBe('0.3714');
        expect(rows.Equation).toMatch(/^y = -0\.004627·x \+ 26/);
    });
});

describe('totals', () => {
    // Category down, Region across, AVG(Discount) and COUNTD(Order ID) as text
    function table(totals: Partial<Sheet['totals']>, extra: Partial<Sheet> = {}): Sheet {
        const label: Pill[] = [
            { id: 'p3', field: 'discount', aggregation: 'avg' },
            { id: 'p4', field: 'order_id', role: 'measure', aggregation: 'countd' },
        ];
        return ordersSheet('s1', 'Table', {
            rows: [{ id: 'p1', field: 'category' }],
            columns: [{ id: 'p2', field: 'region' }],
            layers: [{ id: 'l1', markType: 'text', encodings: { label, detail: [], tooltip: [] } }],
            totals: {
                rowGrandTotals: false,
                columnGrandTotals: false,
                rowGrandTotalsAt: 'right',
                columnGrandTotalsAt: 'bottom',
                using: 'automatic',
                ...totals,
            },
            ...extra,
        });
    }

    // Total rows as { header values → measure values }
    function totalsOf(input: { rows: readonly Row[] }, columns: string[]) {
        return input.rows
            .filter((row) => row[TOTAL_COLUMN])
            .map((row) => columns.map((column) => row[column] ?? null));
    }

    it('re-aggregates grand totals in SQL, so AVG and COUNTD totals are exact', () => {
        const { prepared, compiled } = draw(
            table({ rowGrandTotals: true, columnGrandTotals: true }),
        );
        const column = (pill: string) =>
            compiled.plan.columns.find((c) => c.pills.includes(pill))!.name;
        const [category, region, avg, countd] = ['p1', 'p2', 'p3', 'p4'].map(column);

        // Column grand totals: a Grand Total row, one total per region
        const perRegion = db.run(
            `SELECT region, AVG(discount) a, COUNT(DISTINCT order_id) c FROM dsv_orders
             GROUP BY ALL`,
        );
        const rows = totalsOf(prepared.input, [category, region, avg, countd]);
        for (const expected of perRegion) {
            expect(rows).toContainEqual([
                null,
                expected.region,
                expect.closeTo(Number(expected.a), 9),
                Number(expected.c),
            ]);
        }
        // Row grand totals per category, and the corner: every order once (46, not a sum)
        const perCategory = db.run(
            `SELECT category, AVG(discount) a, COUNT(DISTINCT order_id) c FROM dsv_orders
             GROUP BY ALL`,
        );
        for (const expected of perCategory) {
            expect(rows).toContainEqual([
                expected.category,
                null,
                expect.closeTo(Number(expected.a), 9),
                Number(expected.c),
            ]);
        }
        const overall = scalar('SELECT AVG(discount) FROM dsv_orders');
        expect(rows).toContainEqual([null, null, expect.closeTo(overall, 9), 46]);
        // An order can span categories, so adding up the categories counts some twice
        const sumOfCounts = perCategory.reduce((total, row) => total + Number(row.c), 0);
        expect(sumOfCounts).toBeGreaterThan(46);

        // The grid grew a Grand Total row at the bottom and a column at the right
        const { layout } = prepared.input;
        expect(layout.rowHeaders.at(-1)?.label).toBe(GRAND_TOTAL_LABEL);
        expect(layout.colHeaders.at(-1)?.label).toBe(GRAND_TOTAL_LABEL);
        expect(layout.panes).toHaveLength((perCategory.length + 1) * (perRegion.length + 1));
    });

    it('puts subtotals under each outer member and totals only the surviving marks', () => {
        // Region / Category down, SUM(Sales) as text, subtotals per region, a measure filter
        const sheet = ordersSheet('s1', 'Subtotals', {
            rows: [
                { id: 'p1', field: 'region', subtotals: true },
                { id: 'p2', field: 'category' },
            ],
            layers: [
                {
                    id: 'l1',
                    markType: 'text',
                    encodings: {
                        label: [{ id: 'p3', field: 'sales', aggregation: 'sum' }],
                        detail: [],
                        tooltip: [],
                    },
                },
            ],
            filters: [
                {
                    id: 'f1',
                    field: 'profit',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 0, includeNull: false },
                },
            ],
            totals: {
                rowGrandTotals: false,
                columnGrandTotals: true,
                rowGrandTotalsAt: 'right',
                columnGrandTotalsAt: 'top',
                using: 'automatic',
            },
        });
        const { prepared, compiled } = draw(sheet);
        const column = (pill: string) =>
            compiled.plan.columns.find((c) => c.pills.includes(pill))!.name;
        const surviving = `SELECT region, category, SUM(sales) s FROM dsv_orders GROUP BY ALL
            HAVING SUM(profit) >= 0`;
        const perRegion = db.run(`SELECT region, SUM(s) s FROM (${surviving}) GROUP BY ALL`);
        const rows = totalsOf(prepared.input, [column('p1'), column('p2'), column('p3')]);
        for (const expected of perRegion) {
            expect(rows).toContainEqual([
                expected.region,
                null,
                expect.closeTo(Number(expected.s), 6),
            ]);
        }
        // architecture.md §7.5: the grand total of the surviving marks is 13,532.75
        expect(scalar(`SELECT SUM(s) FROM (${surviving})`)).toBeCloseTo(13532.75, 2);
        expect(rows).toContainEqual([null, null, expect.closeTo(13532.75, 6)]);

        // Grand Total on top, then each region with a Total line closing its group
        const { rowHeaders } = prepared.input.layout;
        expect(rowHeaders[0].label).toBe(GRAND_TOTAL_LABEL);
        for (const region of rowHeaders.slice(1)) {
            expect(region.children.at(-1)?.label).toBe(SUBTOTAL_LABEL);
        }
    });

    it('two-pass totals aggregate the marks shown', () => {
        const { prepared, compiled } = draw(table({ columnGrandTotals: true, using: 'avg' }));
        // No query needed for the totals themselves
        expect(totalsStep(compiled.plan)?.sql).toBeNull();
        const column = (pill: string) =>
            compiled.plan.columns.find((c) => c.pills.includes(pill))!.name;
        const expected = db.run(
            `SELECT region, AVG(c) c FROM (SELECT region, category, COUNT(DISTINCT order_id) c
             FROM dsv_orders GROUP BY ALL) GROUP BY ALL`,
        );
        const rows = totalsOf(prepared.input, [column('p2'), column('p4')]);
        for (const row of expected) {
            expect(rows).toContainEqual([row.region, expect.closeTo(Number(row.c), 9)]);
        }
    });

    it('grows the axis to fit a grand total bar', () => {
        const sheet = ordersSheet('s1', 'Bars', {
            rows: [{ id: 'p1', field: 'region' }],
            columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            totals: {
                rowGrandTotals: false,
                columnGrandTotals: true,
                rowGrandTotalsAt: 'right',
                columnGrandTotalsAt: 'bottom',
                using: 'automatic',
            },
        });
        const { prepared, scene } = draw(sheet);
        const axis = prepared.input.layout.axes[0];
        expect(axis.domain[1]).toBeCloseTo(15997.75, 6);
        // The grand total is a bar like the others, in the last pane row
        const totalBar = scene.marks.find((m) => prepared.input.rows[m.row][TOTAL_COLUMN]);
        expect(totalBar?.tooltip.title).toBe(GRAND_TOTAL_LABEL);
    });
});
