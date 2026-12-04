// @vitest-environment node
// Table calcs end to end on fixtures/orders.csv: compile → DuckDB → assemble's post steps,
// checked against the same calc written as DuckDB window functions (the oracle,
// architecture.md §7.4). Every worked example of calculations.md §3.3–3.5 runs here with
// the orders data in place of the made-up numbers. The made-up tables themselves also run
// through the oracle, so the doc's numbers are checked too.
import { compileOk } from '../../compiler/testing.ts';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import { runPostSteps } from '../../compiler/assemble.ts';
import type { Row } from '../../compiler/types.ts';
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type {
    Addressing,
    CalcField,
    DataSource,
    Pill,
    QuickTableCalc,
    Scalar,
    Sheet,
    TableCalc,
} from '../../spec/index.ts';
import { resolveAddressing, type ViewDimension } from './addressing.ts';
import { evaluateTableCalc } from './evaluate.ts';
import { quickExpression } from './quick.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});

afterAll(() => db?.close());

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

const region: Pill = { id: 'region', field: 'region' };
const category: Pill = { id: 'category', field: 'category' };
const subCategory: Pill = { id: 'sub', field: 'sub_category' };
const year: Pill = { id: 'year', field: 'order_date', date: { mode: 'part', part: 'year' } };

function calcField(id: string, name: string, formula: string): CalcField {
    return {
        id,
        name,
        source: 'calc',
        formula,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'agg',
    };
}

function withCalcs(calcs: CalcField[]): DataSource {
    return { ...ordersDataSource, fields: [...ordersDataSource.fields, ...calcs] };
}

const textLayer = (pills: Pill[]): Sheet['layers'] => [
    { id: 'l1', markType: 'text', encodings: { label: pills, detail: [], tooltip: [] } },
];

// Compile, query and run the post steps, like the view pipeline does
function runSheet(parts: Partial<Sheet>, dataSource: DataSource = ordersDataSource) {
    const sheet = ordersSheet('sheet1', 'Table calc', parts);
    const compiled = compileOk(sheet, dataSource);
    const rows = db.run(compiled.sql ?? '');
    const marks = runPostSteps(compiled.plan.post, rows);
    // The marks query column of a dimension pill
    const column = (pill: string) => {
        const found = compiled.plan.columns.find((c) => c.pills.includes(pill));
        if (!found) throw new Error(`No column for ${pill}`);
        return found.name;
    };
    return { compiled, marks, column };
}

const key = (values: Scalar[]) => JSON.stringify(values);

// Every mark's table calc value matches the oracle row with the same dimension values
function expectOracle(
    marks: Row[],
    markKeys: string[],
    markValue: string,
    oracleSql: string,
    tolerance = 1e-9,
) {
    const oracle = db.run(oracleSql);
    expect(marks.length).toBe(oracle.length);
    const expected = new Map(oracle.map((row) => [key(Object.values(row).slice(0, -1)), row]));
    for (const mark of marks) {
        const id = key(markKeys.map((name) => mark[name] ?? null));
        const row = expected.get(id);
        if (!row) throw new Error(`No oracle row for ${id}`);
        const wanted = Object.values(row).at(-1) ?? null;
        const actual = mark[markValue] ?? null;
        if (typeof wanted === 'number' && typeof actual === 'number') {
            expect(Math.abs(actual - wanted), id).toBeLessThanOrEqual(tolerance);
        } else {
            expect(actual, id).toEqual(wanted);
        }
    }
}

// The base marks of each layout, as the oracle's input
const regionYearMarks = `WITH marks AS (
    SELECT region, year(order_date) AS y, SUM(sales) AS s FROM dsv_orders GROUP BY ALL
)`;
const threeDimensionMarks = `WITH marks AS (
    SELECT region, category, year(order_date) AS y, SUM(sales) AS s FROM dsv_orders GROUP BY ALL
)`;

const quick = (calc: QuickTableCalc, compute: Addressing, nested?: TableCalc['nested']) => ({
    id: 'tc',
    field: 'sales',
    aggregation: 'sum' as const,
    tableCalc: { quick: calc, compute, ...(nested ? { nested } : {}) },
});

const runningSum: QuickTableCalc = { type: 'runningTotal', aggregation: 'sum' };

// ---------------------------------------------------------------------------------------
// §3.3: Region × Year
// ---------------------------------------------------------------------------------------

describe('calculations.md §3.3 on orders: Region on Rows, YEAR(Order Date) on Columns', () => {
    const cases: [string, QuickTableCalc, Addressing, string][] = [
        [
            'running total, Table (across)',
            runningSum,
            { using: 'tableAcross' },
            'SUM(s) OVER (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING)',
        ],
        [
            'running total, Table (down)',
            runningSum,
            { using: 'tableDown' },
            'SUM(s) OVER (PARTITION BY y ORDER BY region ROWS UNBOUNDED PRECEDING)',
        ],
        [
            'running total, Table (across then down)',
            runningSum,
            { using: 'tableAcrossThenDown' },
            'SUM(s) OVER (ORDER BY region, y ROWS UNBOUNDED PRECEDING)',
        ],
        [
            'percent of total, Table (across then down)',
            { type: 'percentOfTotal' },
            { using: 'tableAcrossThenDown' },
            's / SUM(s) OVER ()',
        ],
        [
            'percent of total, Table (across)',
            { type: 'percentOfTotal' },
            { using: 'tableAcross' },
            's / SUM(s) OVER (PARTITION BY region)',
        ],
        [
            'difference, Table (across)',
            { type: 'difference', relativeTo: 'previous' },
            { using: 'tableAcross' },
            's - LAG(s) OVER (PARTITION BY region ORDER BY y)',
        ],
        [
            'percent difference, Table (across)',
            { type: 'percentDifference', relativeTo: 'previous' },
            { using: 'tableAcross' },
            '(s - LAG(s) OVER w) / NULLIF(abs(LAG(s) OVER w), 0)',
        ],
        [
            'rank, Table (down)',
            { type: 'rank', direction: 'desc', variant: 'competition' },
            { using: 'tableDown' },
            'RANK() OVER (PARTITION BY y ORDER BY s DESC)',
        ],
        [
            'rank, Table (across then down)',
            { type: 'rank', direction: 'desc', variant: 'competition' },
            { using: 'tableAcrossThenDown' },
            'RANK() OVER (ORDER BY s DESC)',
        ],
        [
            'moving average, previous 1 and current, Table (across)',
            { type: 'movingCalc', aggregation: 'avg', previous: 1, next: 0, includeCurrent: true },
            { using: 'tableAcross' },
            'AVG(s) OVER (PARTITION BY region ORDER BY y ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)',
        ],
    ];

    it.each(cases)('%s', (_, calc, compute, window) => {
        const { marks, column } = runSheet({
            rows: [region],
            columns: [year],
            layers: textLayer([quick(calc, compute)]),
        });
        expectOracle(
            marks,
            [column('region'), column('year')],
            '$tc_tc',
            `${regionYearMarks}
            SELECT region, y, ${window} FROM marks
            WINDOW w AS (PARTITION BY region ORDER BY y)`,
        );
    });

    it('the made-up table of the doc gives the doc numbers in DuckDB too', () => {
        const values = `WITH marks AS (SELECT * FROM (VALUES
            ('East', 2023, 300::DOUBLE), ('East', 2024, 400::DOUBLE),
            ('West', 2023, 380::DOUBLE), ('West', 2024, 340::DOUBLE)) AS t(region, y, s))`;
        const oracle = db.run(`${values}
            SELECT region, y, s,
                SUM(s) OVER (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING) AS across,
                SUM(s) OVER (ORDER BY region, y ROWS UNBOUNDED PRECEDING) AS across_down,
                round(s / SUM(s) OVER () * 100, 2) AS pct,
                RANK() OVER (ORDER BY s DESC) AS rnk
            FROM marks ORDER BY region, y`);
        expect(oracle.map((row) => [row.across, row.across_down, row.pct, row.rnk])).toEqual([
            [300, 300, 21.13, 4],
            [700, 700, 28.17, 1],
            [380, 1080, 26.76, 2],
            [720, 1420, 23.94, 3],
        ]);

        // And the JS gives what DuckDB gives
        const marks = oracle.map((row) => ({ region: row.region, y: row.y, s: row.s }));
        const dims: ViewDimension[] = [
            {
                column: 'y',
                field: 'y',
                place: 'columns',
                order: [{ column: 'y', direction: 'asc' }],
            },
            {
                column: 'region',
                field: 'region',
                place: 'rows',
                order: [{ column: 'region', direction: 'asc' }],
            },
        ];
        const resolved = resolveAddressing({ using: 'tableAcrossThenDown' }, dims);
        const result = evaluateTableCalc(marks, {
            column: 'tc',
            expr: quickExpression(runningSum, { op: 'column', column: 's' }),
            partitionBy: resolved.partitioning.map((d) => d.column),
            orderBy: resolved.addressing.flatMap((d) => d.order),
        });
        expect(result.map((mark) => mark.tc)).toEqual(oracle.map((row) => row.across_down));
    });
});

// ---------------------------------------------------------------------------------------
// §3.5: three dimensions
// ---------------------------------------------------------------------------------------

describe('calculations.md §3.5 on orders: Region, Category on Rows, YEAR on Columns', () => {
    const cases: [string, Addressing, string][] = [
        ['Pane (down)', { using: 'paneDown' }, 'PARTITION BY region, y ORDER BY category'],
        ['Table (down)', { using: 'tableDown' }, 'PARTITION BY y ORDER BY region, category'],
        [
            'Specific Dimensions = {Region}',
            { using: 'specific', fields: [{ field: 'region' }] },
            'PARTITION BY category, y ORDER BY region',
        ],
        [
            'Specific Dimensions = {Region, Category}, restarting every Region',
            {
                using: 'specific',
                fields: [{ field: 'region' }, { field: 'category' }],
                restartEvery: { field: 'region' },
            },
            'PARTITION BY region, y ORDER BY category',
        ],
    ];

    it.each(cases)('running total, %s', (_, compute, window) => {
        const { marks, column } = runSheet({
            rows: [region, category],
            columns: [year],
            layers: textLayer([quick(runningSum, compute)]),
        });
        expectOracle(
            marks,
            [column('region'), column('category'), column('year')],
            '$tc_tc',
            `${threeDimensionMarks}
            SELECT region, category, y, SUM(s) OVER (${window} ROWS UNBOUNDED PRECEDING)
            FROM marks`,
        );
    });

    it('Specific Dimensions sorted by a field: by SUM(Profit), descending', () => {
        const compute: Addressing = {
            using: 'specific',
            fields: [{ field: 'category' }],
            sort: { field: 'profit', aggregation: 'sum', direction: 'desc' },
        };
        const { marks, column } = runSheet({
            rows: [region, category],
            columns: [year],
            layers: textLayer([quick(runningSum, compute)]),
        });
        expectOracle(
            marks,
            [column('region'), column('category'), column('year')],
            '$tc_tc',
            `WITH marks AS (
                SELECT region, category, year(order_date) AS y, SUM(sales) AS s,
                    SUM(profit) AS p
                FROM dsv_orders GROUP BY ALL
            )
            SELECT region, category, y, SUM(s) OVER (
                PARTITION BY region, y ORDER BY p DESC NULLS LAST, category
                ROWS UNBOUNDED PRECEDING)
            FROM marks`,
        );
    });
});

// ---------------------------------------------------------------------------------------
// §3.4: rank ties
// ---------------------------------------------------------------------------------------

describe('calculations.md §3.4 on orders: rank ties', () => {
    // Order lines per Sub-Category has ties
    const lines: Pill = { id: 'lines', field: 'order_id', role: 'measure', aggregation: 'count' };
    const rankPill = (calc: QuickTableCalc): Pill => ({
        ...lines,
        id: 'tc',
        tableCalc: { quick: calc, compute: { using: 'tableDown' } },
    });
    const ordersMarks = `WITH marks AS (
        SELECT sub_category, COUNT(order_id) AS v FROM dsv_orders GROUP BY ALL
    )`;

    it('the data has ties', () => {
        const counts = db.run(`${ordersMarks} SELECT v, COUNT(*) AS n FROM marks GROUP BY v`);
        expect(counts.some((row) => (row.n as number) > 1)).toBe(true);
    });

    const cases: [string, QuickTableCalc, string][] = [
        [
            'RANK (competition)',
            { type: 'rank', direction: 'desc', variant: 'competition' },
            'RANK() OVER (ORDER BY v DESC)',
        ],
        [
            'RANK_MODIFIED',
            { type: 'rank', direction: 'desc', variant: 'modified' },
            'COUNT(*) OVER (ORDER BY v DESC RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)',
        ],
        [
            'RANK_DENSE',
            { type: 'rank', direction: 'desc', variant: 'dense' },
            'DENSE_RANK() OVER (ORDER BY v DESC)',
        ],
        [
            'RANK_UNIQUE, ties in view order',
            { type: 'rank', direction: 'desc', variant: 'unique' },
            'ROW_NUMBER() OVER (ORDER BY v DESC, sub_category)',
        ],
        [
            'RANK ascending',
            { type: 'rank', direction: 'asc', variant: 'competition' },
            'RANK() OVER (ORDER BY v ASC)',
        ],
        [
            'RANK_PERCENTILE',
            { type: 'percentile', direction: 'asc' },
            `(COUNT(*) OVER (ORDER BY v ASC RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - 1)
                / (COUNT(*) OVER () - 1)`,
        ],
    ];

    it.each(cases)('%s', (_, calc, window) => {
        const { marks, column } = runSheet({
            rows: [subCategory],
            layers: textLayer([rankPill(calc)]),
        });
        expectOracle(
            marks,
            [column('sub')],
            '$tc_tc',
            `${ordersMarks} SELECT sub_category, ${window} FROM marks`,
        );
    });
});

// ---------------------------------------------------------------------------------------
// Formulas, TOTAL and nested table calcs
// ---------------------------------------------------------------------------------------

describe('table calc formulas on orders', () => {
    const formulaSheet = (formula: string, tableCalc?: TableCalc, more: CalcField[] = []) => {
        const field = calcField('f', 'Calc', formula);
        return runSheet(
            {
                rows: [region],
                columns: [year],
                layers: textLayer([
                    {
                        id: 'tc',
                        field: 'f',
                        aggregation: 'agg',
                        ...(tableCalc ? { tableCalc } : {}),
                    },
                ]),
            },
            withCalcs([field, ...more]),
        );
    };
    const across: TableCalc = { compute: { using: 'tableAcross' } };

    it.each([
        [
            'WINDOW_AVG with bounds',
            'WINDOW_AVG(SUM([Sales]), -1, 1)',
            'AVG(s) OVER (PARTITION BY region ORDER BY y ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING)',
        ],
        [
            'LOOKUP of the first mark',
            'SUM([Sales]) - LOOKUP(SUM([Sales]), FIRST())',
            's - FIRST_VALUE(s) OVER (PARTITION BY region ORDER BY y)',
        ],
        [
            'INDEX and SIZE',
            'INDEX() * 100 + SIZE()',
            'ROW_NUMBER() OVER w * 100 + COUNT(*) OVER (PARTITION BY region)',
        ],
        [
            'PREVIOUS_VALUE as a running sum',
            'PREVIOUS_VALUE(0) + SUM([Sales])',
            'SUM(s) OVER (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING)',
        ],
        [
            'scalar functions and IF on top',
            'IF RUNNING_SUM(SUM([Sales])) > 2000 THEN ROUND(RUNNING_SUM(SUM([Sales])), 0) ELSE 0 END',
            `CASE WHEN SUM(s) OVER w2 > 2000 THEN round(SUM(s) OVER w2, 0) ELSE 0 END`,
        ],
    ])('%s', (_, formula, window) => {
        const { marks, column } = formulaSheet(formula, across);
        expectOracle(
            marks,
            [column('region'), column('year')],
            '$tc_tc',
            `${regionYearMarks}
            SELECT region, y, ${window} FROM marks
            WINDOW w AS (PARTITION BY region ORDER BY y),
                w2 AS (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING)`,
        );
    });

    it('TOTAL re-aggregates the underlying rows, WINDOW_AVG averages the marks', () => {
        const { marks, column } = formulaSheet('AVG([Sales]) / TOTAL(AVG([Sales]))', across);
        expectOracle(
            marks,
            [column('region'), column('year')],
            '$tc_tc',
            `WITH marks AS (
                SELECT region, year(order_date) AS y, AVG(sales) AS a FROM dsv_orders GROUP BY ALL
            ), totals AS (
                SELECT region, AVG(sales) AS t FROM dsv_orders GROUP BY ALL
            )
            SELECT marks.region, y, a / t FROM marks JOIN totals USING (region)`,
        );
        // Not the same as the average of the marks
        const windowed = formulaSheet('AVG([Sales]) / WINDOW_AVG(AVG([Sales]))', across);
        const first = (rows: Row[]) => rows.find((m) => m[column('region')] === 'North');
        expect(first(marks)?.$tc_tc).not.toBeCloseTo(first(windowed.marks)?.$tc_tc as number, 6);
    });

    it('a quick percent of total of AVG uses TOTAL', () => {
        const avg: Pill = {
            id: 'tc',
            field: 'sales',
            aggregation: 'avg',
            tableCalc: { quick: { type: 'percentOfTotal' }, compute: { using: 'tableDown' } },
        };
        const { marks, column, compiled } = runSheet({
            rows: [region],
            columns: [year],
            layers: textLayer([avg]),
        });
        expect(compiled.sql).toContain('tc_total_0');
        expectOracle(
            marks,
            [column('region'), column('year')],
            '$tc_tc',
            `WITH marks AS (
                SELECT region, year(order_date) AS y, AVG(sales) AS a FROM dsv_orders GROUP BY ALL
            ), totals AS (
                SELECT year(order_date) AS y, AVG(sales) AS t FROM dsv_orders GROUP BY ALL
            )
            SELECT region, marks.y, a / t FROM marks JOIN totals USING (y)`,
        );
    });

    it('nested: a running sum of a running sum, each with its own addressing', () => {
        const running = calcField('running', 'Running Sales', 'RUNNING_SUM(SUM([Sales]))');
        // The outer calc runs down, the inner one across
        const tableCalc: TableCalc = {
            compute: { using: 'tableDown' },
            nested: { running: { using: 'tableAcross' } },
        };
        const { marks, column } = formulaSheet('RUNNING_SUM([Running Sales])', tableCalc, [
            running,
        ]);
        expectOracle(
            marks,
            [column('region'), column('year')],
            '$tc_tc',
            `${regionYearMarks}, inner_calc AS (
                SELECT region, y,
                    SUM(s) OVER (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING) AS r
                FROM marks
            )
            SELECT region, y,
                SUM(r) OVER (PARTITION BY y ORDER BY region ROWS UNBOUNDED PRECEDING)
            FROM inner_calc`,
        );
    });

    it('nested: a quick calc on a table calc field', () => {
        const running = calcField('running', 'Running Sales', 'RUNNING_SUM(SUM([Sales]))');
        const field = runSheet(
            {
                rows: [region],
                columns: [year],
                layers: textLayer([
                    {
                        id: 'tc',
                        field: 'running',
                        aggregation: 'agg',
                        tableCalc: {
                            quick: { type: 'rank', direction: 'desc', variant: 'competition' },
                            compute: { using: 'tableDown' },
                            nested: { running: { using: 'tableAcross' } },
                        },
                    },
                ]),
            },
            withCalcs([running]),
        );
        expectOracle(
            field.marks,
            [field.column('region'), field.column('year')],
            '$tc_tc',
            `${regionYearMarks}, inner_calc AS (
                SELECT region, y,
                    SUM(s) OVER (PARTITION BY region ORDER BY y ROWS UNBOUNDED PRECEDING) AS r
                FROM marks
            )
            SELECT region, y, RANK() OVER (PARTITION BY y ORDER BY r DESC) FROM inner_calc`,
        );
    });

    it('without a tableCalc on the pill, a view with dims only on Rows runs down', () => {
        const field = calcField('f', 'Calc', 'RUNNING_SUM(SUM([Sales]))');
        const { marks, column } = runSheet(
            { rows: [region], layers: textLayer([{ id: 'tc', field: 'f', aggregation: 'agg' }]) },
            withCalcs([field]),
        );
        expectOracle(
            marks,
            [column('region')],
            '$tc_tc',
            `WITH marks AS (SELECT region, SUM(sales) AS s FROM dsv_orders GROUP BY ALL)
            SELECT region, SUM(s) OVER (ORDER BY region ROWS UNBOUNDED PRECEDING) FROM marks`,
        );
    });
});

// ---------------------------------------------------------------------------------------
// §3.6: table calc filters hide marks, they never change what step 8 computed
// ---------------------------------------------------------------------------------------

describe('calculations.md §3.6 on orders: table calcs and filters', () => {
    const share: Pill = {
        id: 'tc',
        field: 'sales',
        aggregation: 'sum',
        tableCalc: { quick: { type: 'percentOfTotal' }, compute: { using: 'tableDown' } },
    };
    const byRegion = (marks: Row[], column: string) =>
        Object.fromEntries(marks.map((mark) => [mark[column], mark.$tc_tc]));
    const unfiltered = () => {
        const { marks, column } = runSheet({ rows: [region], layers: textLayer([share]) });
        return byRegion(marks, column('region'));
    };

    it('a dimension filter runs first: the total is what is left', () => {
        const { marks, column } = runSheet({
            rows: [region],
            layers: textLayer([share]),
            filters: [
                {
                    id: 'f1',
                    field: 'region',
                    stage: 'dimension',
                    condition: { kind: 'list', values: ['East'], exclude: false },
                },
            ],
        });
        expect(byRegion(marks, column('region'))).toEqual({ East: 1 });
    });

    it('a filter on LOOKUP(MIN([Region]), 0) hides East and keeps every share', () => {
        const lookup = calcField('region_lookup', 'Region Lookup', 'LOOKUP(MIN([Region]), 0)');
        const { marks, column } = runSheet(
            {
                rows: [region],
                layers: textLayer([share]),
                filters: [
                    {
                        id: 'f1',
                        field: 'region_lookup',
                        stage: 'tableCalc',
                        tableCalc: { compute: { using: 'tableDown' } },
                        condition: { kind: 'list', values: ['East'], exclude: true },
                    },
                ],
            },
            withCalcs([{ ...lookup, dataType: 'string' }]),
        );
        const { East, ...others } = unfiltered();
        expect(East).toBeGreaterThan(0);
        expect(byRegion(marks, column('region'))).toEqual(others);
    });

    it('a filter on a quick running total hides marks, the running total stays', () => {
        const runningSales: Pill = {
            id: 'tc',
            field: 'sales',
            aggregation: 'sum',
            tableCalc: { quick: runningSum, compute: { using: 'tableDown' } },
        };
        const sheet = (filters: Sheet['filters']) =>
            runSheet({ rows: [region], layers: textLayer([runningSales]), filters });
        const all = sheet([]);
        const filtered = sheet([
            {
                id: 'f1',
                field: 'sales',
                aggregation: 'sum',
                stage: 'tableCalc',
                tableCalc: { quick: runningSum, compute: { using: 'tableDown' } },
                condition: { kind: 'range', min: 5000, includeNull: false },
            },
        ]);
        const region0 = all.column('region');
        const kept = all.marks.filter((mark) => (mark.$tc_tc as number) >= 5000);
        expect(kept.length).toBeGreaterThan(0);
        expect(kept.length).toBeLessThan(all.marks.length);
        expect(byRegion(filtered.marks, region0)).toEqual(byRegion(kept, region0));
    });
});
