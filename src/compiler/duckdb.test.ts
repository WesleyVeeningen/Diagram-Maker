// @vitest-environment node
// The compiled SQL, run for real: DuckDB (blocking Node build) on fixtures/orders.csv.
// 1. Every fixtures/expected answer the compiler can express today must match, money
//    within 0.005. The ones that need later features are listed as todos with their issue.
//    They also run on the view src/data (#12) builds, with the fields it infers.
// 2. Every vizql.md example runs, and its pane grid matches what the raw rows say.
import fs from 'node:fs';
import path from 'node:path';
import { ordersDataSource, ordersSheet } from '../spec/examples/orders.ts';
import type { CalcField, DataSource, Pill, Scalar, Sheet } from '../spec/index.ts';
import { assemble, compareValues, runPostSteps } from './assemble.ts';
import { openOrders, ordersCsvPath, plainRows } from './duckdbTesting.ts';
import type { QueryEngine } from '../data/engine.ts';
import { loadDataSource } from '../data/load.ts';
import { createNodeEngine } from '../data/nodeEngine.ts';
import { datePartSql, dateTruncSql } from './sql.ts';
import { compileOk, exampleSheet } from './testing.ts';
import type { Row } from './types.ts';

const expectedFolder = path.resolve(import.meta.dirname, '../../fixtures/expected');

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders');
});

afterAll(() => db?.close());

// ---------------------------------------------------------------------------------------
// fixtures/expected
// ---------------------------------------------------------------------------------------

interface ExpectedFile {
    name: string;
    result: Record<string, Scalar>[];
}

function readExpected(name: string): ExpectedFile {
    return JSON.parse(fs.readFileSync(path.join(expectedFolder, `${name}.json`), 'utf8'));
}

interface ExpectedKey {
    // The pill whose column holds this value
    pill: string;
    // A table calc pill reads a column the post steps add, not a query column
    column?: string;
    // Our value in the fixture's format, like 2023 → "2023"
    format?: (value: Scalar) => Scalar;
    // Money (the default) is rounded to 2 decimals, averages and ratios to 4
    tolerance?: number;
}

interface ExpectedCase {
    file: string;
    sheet: Partial<Sheet>;
    keys: Record<string, ExpectedKey>;
    // Calculated fields the sheet uses, added to the data source
    calcs?: CalcField[];
}

function withCalcs(dataSource: DataSource, calcs: CalcField[] = []): DataSource {
    return { ...dataSource, fields: [...dataSource.fields, ...calcs] };
}

const calc = (
    id: string,
    name: string,
    formula: string,
    dataType: CalcField['dataType'],
    aggregate: boolean,
): CalcField => ({
    id,
    name,
    source: 'calc',
    formula,
    dataType,
    role: 'measure',
    kind: 'continuous',
    defaultAggregation: aggregate ? 'agg' : 'sum',
});

const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});
const sum = (id: string, field: string): Pill => ({ id, field, aggregation: 'sum' });
// A dimension field aggregated as a measure, like COUNTD(order_id)
const asMeasure = (id: string, field: string, aggregation: Pill['aggregation']): Pill => ({
    id,
    field,
    role: 'measure',
    aggregation,
});
const label = (pills: Pill[]) => [
    { id: 'l1', markType: 'auto' as const, encodings: { label: pills, detail: [], tooltip: [] } },
];

const fourDecimals = 0.00005;

const expectedCases: ExpectedCase[] = [
    {
        file: 'sales-by-region',
        sheet: { rows: [dim('p1', 'region')], columns: [sum('p2', 'sales')] },
        keys: { region: { pill: 'p1' }, sum_sales: { pill: 'p2' } },
    },
    {
        file: 'sales-by-city',
        sheet: { rows: [dim('p1', 'city')], columns: [sum('p2', 'sales')] },
        keys: { city: { pill: 'p1' }, sum_sales: { pill: 'p2' } },
    },
    {
        file: 'avg-discount-by-sub-category',
        sheet: {
            rows: [dim('p1', 'sub_category')],
            columns: [{ id: 'p2', field: 'discount', aggregation: 'avg' }],
        },
        keys: {
            sub_category: { pill: 'p1' },
            avg_discount: { pill: 'p2', tolerance: fourDecimals },
        },
    },
    {
        file: 'orders-by-segment',
        sheet: {
            rows: [dim('p1', 'segment')],
            layers: label([
                asMeasure('p2', 'order_id', 'countd'),
                asMeasure('p3', 'order_id', 'count'),
                sum('p4', 'quantity'),
            ]),
        },
        keys: {
            segment: { pill: 'p1' },
            countd_orders: { pill: 'p2' },
            count_lines: { pill: 'p3' },
            sum_quantity: { pill: 'p4' },
        },
    },
    {
        file: 'sales-by-year',
        sheet: {
            columns: [dim('p1', 'order_date', { date: { mode: 'part', part: 'year' } })],
            rows: [sum('p2', 'sales'), sum('p3', 'profit')],
        },
        keys: {
            year: { pill: 'p1', format: (value) => String(value) },
            sum_sales: { pill: 'p2' },
            sum_profit: { pill: 'p3' },
        },
    },
    {
        file: 'sales-by-month',
        sheet: {
            columns: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
            rows: [sum('p2', 'sales')],
        },
        keys: {
            month: { pill: 'p1', format: (value) => String(value).slice(0, 7) },
            sum_sales: { pill: 'p2' },
        },
    },
    {
        file: 'sales-profit-by-region-category',
        sheet: {
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            layers: label([sum('p3', 'sales'), sum('p4', 'profit')]),
        },
        keys: {
            region: { pill: 'p1' },
            category: { pill: 'p2' },
            sum_sales: { pill: 'p3' },
            sum_profit: { pill: 'p4' },
        },
    },
    {
        file: 'grand-totals',
        // No dimensions: one mark, the whole table
        sheet: {
            layers: label([
                // order_id is never null, so counting it counts the rows
                asMeasure('p1', 'order_id', 'count'),
                asMeasure('p2', 'order_id', 'countd'),
                asMeasure('p3', 'customer_name', 'countd'),
                sum('p4', 'sales'),
                sum('p5', 'quantity'),
                sum('p6', 'profit'),
                { id: 'p7', field: 'profit', aggregation: 'count' },
                { id: 'p8', field: 'discount', aggregation: 'avg' },
                { ...asMeasure('p9', 'order_date', 'min'), date: { mode: 'exact' } },
                { ...asMeasure('p10', 'order_date', 'max'), date: { mode: 'exact' } },
            ]),
        },
        keys: {
            count_rows: { pill: 'p1' },
            countd_orders: { pill: 'p2' },
            countd_customers: { pill: 'p3' },
            sum_sales: { pill: 'p4' },
            sum_quantity: { pill: 'p5' },
            sum_profit: { pill: 'p6' },
            count_profit: { pill: 'p7' },
            avg_discount: { pill: 'p8', tolerance: fourDecimals },
            min_order_date: { pill: 'p9' },
            max_order_date: { pill: 'p10' },
        },
    },
    {
        file: 'profit-ratio-by-category',
        // An aggregate calc: aggregate first, then divide
        calcs: [
            calc('profit_ratio', 'Profit Ratio', 'SUM([Profit]) / SUM([Sales])', 'float', true),
        ],
        sheet: {
            rows: [dim('p1', 'category')],
            layers: label([
                sum('p2', 'sales'),
                sum('p3', 'profit'),
                { id: 'p4', field: 'profit_ratio', aggregation: 'agg' },
            ]),
        },
        keys: {
            category: { pill: 'p1' },
            sum_sales: { pill: 'p2' },
            sum_profit: { pill: 'p3' },
            profit_ratio: { pill: 'p4', tolerance: fourDecimals },
        },
    },
    {
        file: 'avg-days-to-ship-by-region',
        // A row-level calc in the rows stage, averaged by the pill
        calcs: [
            calc(
                'days_to_ship',
                'Days to Ship',
                "DATEDIFF('day', [Order Date], [Ship Date])",
                'integer',
                false,
            ),
        ],
        sheet: {
            rows: [dim('p1', 'region')],
            columns: [{ id: 'p2', field: 'days_to_ship', aggregation: 'avg' }],
        },
        keys: {
            region: { pill: 'p1' },
            avg_days_to_ship: { pill: 'p2', tolerance: fourDecimals },
        },
    },
    {
        file: 'negative-profit-lines',
        // Profit as a discrete dimension first, so the lines come back sorted by profit.
        // A formula keeps it strictly below zero: null and 0 (ORD-1014) don't pass.
        sheet: {
            rows: [
                dim('p1', 'profit', { role: 'dimension', kind: 'discrete' }),
                dim('p2', 'order_id'),
                dim('p3', 'product'),
            ],
            filters: [
                {
                    id: 'f1',
                    field: 'profit',
                    stage: 'dimension',
                    condition: { kind: 'formula', formula: '[Profit] < 0' },
                },
            ],
        },
        keys: { profit: { pill: 'p1' }, order_id: { pill: 'p2' }, product: { pill: 'p3' } },
    },
    {
        file: 'top-5-products-by-sales',
        sheet: {
            rows: [
                dim('p1', 'product', {
                    sort: { by: 'field', field: 'sales', aggregation: 'sum', direction: 'desc' },
                }),
            ],
            columns: [sum('p2', 'sales')],
            filters: [
                {
                    id: 'f1',
                    field: 'product',
                    stage: 'dimension',
                    condition: {
                        kind: 'topN',
                        direction: 'top',
                        n: 5,
                        by: 'sales',
                        aggregation: 'sum',
                    },
                },
            ],
        },
        keys: { product: { pill: 'p1' }, sum_sales: { pill: 'p2' } },
    },
    {
        file: 'running-total-sales-by-month',
        // A quick table calc, run on the marks after the query: down the months
        sheet: {
            rows: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
            layers: label([
                sum('p2', 'sales'),
                {
                    ...sum('p3', 'sales'),
                    tableCalc: {
                        quick: { type: 'runningTotal', aggregation: 'sum' },
                        compute: { using: 'tableDown' },
                    },
                },
            ]),
        },
        keys: {
            month: { pill: 'p1', format: (value) => String(value).slice(0, 7) },
            sum_sales: { pill: 'p2' },
            running_sum_sales: { pill: 'p3', column: '$tc_p3' },
        },
    },
    {
        file: 'fixed-lod-sales-per-customer',
        // A FIXED LOD (#24) is row level: one customer total on each of their rows, so MIN
        // reads it back once
        calcs: [
            calc(
                'customer_sales',
                'Customer Sales',
                '{FIXED [Customer Name] : SUM([Sales])}',
                'float',
                false,
            ),
        ],
        sheet: {
            rows: [dim('p1', 'customer_name')],
            layers: label([{ id: 'p2', field: 'customer_sales', aggregation: 'min' }]),
        },
        keys: { customer_name: { pill: 'p1' }, customer_sales: { pill: 'p2' } },
    },
    {
        file: 'fixed-lod-customer-cohort-by-year',
        // The year of a customer's first order, as a dimension
        calcs: [
            {
                ...calc(
                    'first_order',
                    'First Order',
                    '{FIXED [Customer Name] : MIN([Order Date])}',
                    'date',
                    false,
                ),
                role: 'dimension',
                kind: 'discrete',
                defaultAggregation: 'min',
            },
        ],
        sheet: {
            rows: [dim('p1', 'first_order', { date: { mode: 'part', part: 'year' } })],
            layers: label([asMeasure('p2', 'customer_name', 'countd'), sum('p3', 'sales')]),
        },
        keys: {
            cohort_year: { pill: 'p1', format: (value) => String(value) },
            countd_customers: { pill: 'p2' },
            sum_sales: { pill: 'p3' },
        },
    },
];

// Expected answers that need features later issues build
const laterCases: { file: string; issue: string; needs: string }[] = [];

// Same rows as the expected file, in the same order (the fixtures sort the way the view does)
function checkExpected(testCase: ExpectedCase, compiled: CompiledSheet, rows: Row[]) {
    const expected = readExpected(testCase.file).result;
    expect(rows).toHaveLength(expected.length);

    expected.forEach((expectedRow, index) => {
        for (const [key, spec] of Object.entries(testCase.keys)) {
            const column =
                spec.column ?? compiled.plan.columns.find((c) => c.pills.includes(spec.pill))?.name;
            if (!column) throw new Error(`No column for ${spec.pill}`);
            const raw = rows[index][column];
            const actual = spec.format ? spec.format(raw) : raw;
            const wanted = expectedRow[key];
            const where = `${testCase.file} row ${index} ${key}`;

            if (typeof wanted === 'number' && typeof actual === 'number') {
                expect(Math.abs(actual - wanted), where).toBeLessThanOrEqual(
                    spec.tolerance ?? 0.005,
                );
            } else {
                expect(actual, where).toEqual(wanted);
            }
        }
    });
}

type CompiledSheet = ReturnType<typeof compileOk>;

describe('compiled SQL against fixtures/expected', () => {
    it('covers every expected file, now or as a todo', () => {
        const files = fs
            .readdirSync(expectedFolder)
            .filter((name) => name.endsWith('.json'))
            .map((name) => name.replace(/\.json$/, ''))
            .sort();
        const covered = [...expectedCases, ...laterCases].map((item) => item.file).sort();
        expect(covered).toEqual(files);
    });

    for (const testCase of expectedCases) {
        it(testCase.file, () => {
            const sheet = ordersSheet('sheet1', testCase.file, testCase.sheet);
            const compiled = compileOk(sheet, withCalcs(ordersDataSource, testCase.calcs));
            const rows = runPostSteps(compiled.plan.post, db.run(compiled.sql ?? ''));
            checkExpected(testCase, compiled, rows);
        });
    }

    for (const later of laterCases) {
        it.todo(`${later.file}: needs ${later.needs} (${later.issue})`);
    }
});

// The same answers through src/data (#12): its loader builds the table and view and infers
// the fields, its engine runs the SQL
describe('compiled SQL on the view src/data builds', () => {
    let engine: QueryEngine;
    let loaded: DataSource;

    beforeAll(async () => {
        engine = await createNodeEngine();
        const bytes = fs.readFileSync(ordersCsvPath);
        loaded = await loadDataSource(engine, { name: 'orders.csv', bytes });
    });

    afterAll(() => engine?.close());

    for (const testCase of expectedCases) {
        it(testCase.file, async () => {
            const sheet = ordersSheet('sheet1', testCase.file, testCase.sheet);
            const compiled = compileOk(sheet, withCalcs(loaded, testCase.calcs));
            const result = await engine.run(compiled.sql ?? '');
            const rows = runPostSteps(compiled.plan.post, plainRows(result.arrow));
            checkExpected(testCase, compiled, rows);
        });
    }
});

// ---------------------------------------------------------------------------------------
// vizql.md examples
// ---------------------------------------------------------------------------------------

// Sorted distinct values, nulls last
function distinct(values: Scalar[]): Scalar[] {
    const byKey = new Map(values.map((value) => [JSON.stringify(value), value]));
    return [...byKey.values()].sort(compareValues);
}

function distinctTuples(tuples: Scalar[][]): Scalar[][] {
    const byKey = new Map(tuples.map((tuple) => [JSON.stringify(tuple), tuple]));
    return [...byKey.values()].sort((a, b) => {
        for (let i = 0; i < a.length; i++) {
            const order = compareValues(a[i], b[i]);
            if (order !== 0) return order;
        }
        return 0;
    });
}

function sumBy(rows: Row[], key: (row: Row) => string, column: string) {
    const totals = new Map<string, number>();
    for (const row of rows) {
        const value = row[column];
        if (typeof value === 'number') totals.set(key(row), (totals.get(key(row)) ?? 0) + value);
    }
    return totals;
}

const year = (row: Row) => Number(String(row.order_date).slice(0, 4));

function runExample(id: string, change: (sheet: Sheet) => Sheet = (sheet) => sheet) {
    const { sheet, dataSource } = exampleSheet(id);
    const compiled = compileOk(change(sheet), dataSource);
    const rows = db.run(compiled.sql ?? '');
    return { compiled, rows, grid: assemble(compiled, rows) };
}

describe('vizql.md examples in DuckDB', () => {
    it('Ex 1: one bar per category with its total sales', () => {
        const { grid } = runExample('ex1');
        const categories = distinct(orders.map((row) => row.category));
        const totals = sumBy(orders, (row) => String(row.category), 'sales');

        expect(grid.cols.map((line) => line.tuple)).toEqual(categories.map((c) => [c]));
        grid.panes.forEach((pane, index) => {
            expect(pane.marks).toHaveLength(1);
            const total = totals.get(String(categories[index])) ?? 0;
            expect(grid.marks[pane.marks[0]].m0).toBeCloseTo(total, 2);
        });
    });

    it('Ex 2: regions × years crosstab', () => {
        const { grid } = runExample('ex2');
        const regions = distinct(orders.map((row) => row.region));
        const years = distinct(orders.map(year));

        expect(grid.rows.map((line) => line.tuple)).toEqual(regions.map((r) => [r]));
        expect(grid.cols.map((line) => line.tuple)).toEqual(years.map((y) => [y]));
        expect(grid.panes).toHaveLength(regions.length * years.length);
        const combos = distinctTuples(orders.map((row) => [row.region, year(row)]));
        expect(grid.marks).toHaveLength(combos.length);
    });

    it('Ex 3: only the category / sub-category pairs in the data', () => {
        const { grid } = runExample('ex3');
        const pairs = distinctTuples(orders.map((row) => [row.category, row.sub_category]));

        expect(grid.rows.map((line) => line.tuple)).toEqual(pairs);
        expect(grid.rowHeaders.map((node) => node.value)).toEqual(
            distinct(orders.map((row) => row.category)),
        );
        expect(grid.cols).toHaveLength(1);
    });

    it('Ex 4: every year × every region with Show Empty Columns', () => {
        const { grid } = runExample('ex4');
        const years = distinct(orders.map(year));
        const regions = distinct(orders.map((row) => row.region));

        expect(grid.cols).toHaveLength(years.length * regions.length);
        expect(grid.colHeaders.map((node) => node.value)).toEqual(years);
    });

    it('Ex 5: one line per measure over 24 months', () => {
        const { grid } = runExample('ex5');
        const months = distinct(orders.map((row) => String(row.order_date).slice(0, 7)));

        expect(grid.marks.map((mark) => String(mark.d0).slice(0, 7))).toEqual(months);
        expect(grid.rows).toHaveLength(2);
        expect(grid.panes.map((pane) => pane.yAxes)).toEqual([['y:p2'], ['y:p3']]);
        expect(grid.axes[0].domain).toEqual([`${months[0]}-01`, `${months.at(-1)}-01`]);
    });

    it('Ex 6: one dot per customer in a single pane', () => {
        const { grid } = runExample('ex6');
        const customers = distinct(orders.map((row) => row.customer_name));

        expect(grid.panes).toHaveLength(1);
        expect(grid.panes[0].marks).toHaveLength(customers.length);
    });

    it('Ex 7: segment / category rows × region columns, each with an axis', () => {
        const { grid } = runExample('ex7');
        const rowTuples = distinctTuples(orders.map((row) => [row.segment, row.category]));
        const regions = distinct(orders.map((row) => row.region));

        // The null segment (ORD-1041) is its own header, sorted last
        expect(grid.rows.map((line) => line.tuple)).toEqual(rowTuples);
        expect(grid.rowHeaders.at(-1)?.value).toBeNull();
        expect(grid.cols.map((line) => line.tuple)).toEqual(regions.map((r) => [r]));
        expect(grid.panes).toHaveLength(rowTuples.length * regions.length);
    });

    it('Ex 8: stacked bars reach the category totals', () => {
        const { grid } = runExample('ex8');
        const totals = [...sumBy(orders, (row) => String(row.category), 'sales').values()];

        expect(grid.cols).toHaveLength(totals.length);
        expect(grid.axes[0].domain?.[1]).toBeCloseTo(Math.max(...totals), 2);
        const combos = distinctTuples(orders.map((row) => [row.category, row.segment]));
        expect(grid.marks).toHaveLength(combos.length);
    });

    it('Ex 9 (without its filters): one page per year, months as columns', () => {
        const { grid, compiled, rows } = runExample('ex9', (sheet) => ({ ...sheet, filters: [] }));
        const years = distinct(orders.map(year));
        expect(grid.pages).toEqual(years.map((y) => [y]));

        years.forEach((pageYear, page) => {
            const months = distinct(
                orders
                    .filter((row) => year(row) === pageYear)
                    .map((row) => Number(String(row.order_date).slice(5, 7))),
            );
            const pageGrid = assemble(compiled, rows, { page });
            expect(pageGrid.cols.map((line) => line.tuple)).toEqual(months.map((m) => [m]));
        });
    });

    it('Ex 9: only West, only months selling 1,000 or more, one page per year', () => {
        const { grid, compiled, rows } = runExample('ex9');
        const month = (row: Row) => Number(String(row.order_date).slice(5, 7));
        const west = orders.filter((row) => row.region === 'West');
        const totals = sumBy(west, (row) => `${year(row)}-${month(row)}`, 'sales');
        const kept = [...totals].filter(([, total]) => total >= 1000).map(([key]) => key);

        expect(rows.map((row) => `${row.d1}-${row.d0}`).sort()).toEqual(kept.sort());
        const years = distinct(kept.map((key) => Number(key.split('-')[0])));
        expect(grid.pages).toEqual(years.map((y) => [y]));
        years.forEach((_, page) => {
            const pageGrid = assemble(compiled, rows, { page });
            pageGrid.marks.forEach((mark) => expect(mark.m0).toBeGreaterThanOrEqual(1000));
        });
    });

    it('Ex 10: sub-category × region heat map', () => {
        const { grid } = runExample('ex10');
        const subCategories = distinct(orders.map((row) => row.sub_category));
        const regions = distinct(orders.map((row) => row.region));

        expect(grid.rows).toHaveLength(subCategories.length);
        expect(grid.cols).toHaveLength(regions.length);
        expect(grid.panes).toHaveLength(subCategories.length * regions.length);
    });

    it('Ex 11: both measures in one pane, months on a shared time axis', () => {
        const { grid } = runExample('ex11');
        expect(grid.panes).toHaveLength(1);
        expect(grid.panes[0].marks).toHaveLength(24);
        expect(grid.panes[0].yAxes).toEqual(['y:p2', 'y:p3']);
    });

    it('Ex 12: one bar per sales bucket of 100', () => {
        const { grid } = runExample('ex12');
        const bins = distinct(orders.map((row) => Math.floor(Number(row.sales) / 100) * 100));
        const counts = grid.marks.map((mark) => mark.m0 as number);

        expect(grid.cols.map((line) => line.tuple)).toEqual(bins.map((b) => [b]));
        expect(counts.reduce((total, count) => total + count, 0)).toBe(orders.length);
    });

    it('Ex 13: regions × measures, matching sales-by-region', () => {
        const { grid } = runExample('ex13');
        const salesByRegion = readExpected('sales-by-region').result;

        expect(grid.rows).toHaveLength(salesByRegion.length);
        expect(grid.cols.map((line) => line.tuple)).toEqual([['p4'], ['p5'], ['p6']]);
        // The Sales column of the crosstab
        const salesPanes = grid.panes.filter((pane) => pane.col === 0);
        salesPanes.forEach((pane, index) => {
            const mark = grid.marks[pane.marks[0]];
            expect(mark.d0).toBe(salesByRegion[index].region);
            expect(mark.$measure_values).toBeCloseTo(salesByRegion[index].sum_sales as number, 2);
        });
    });
});

// ---------------------------------------------------------------------------------------
// Date SQL, checked against known calendar facts
// ---------------------------------------------------------------------------------------

describe('date parts and truncations in DuckDB', () => {
    // 2024-01-01 is a Monday, 2023-01-01 a Sunday
    function evaluate(sql: (expr: string) => string, date: string) {
        return db.run(`SELECT ${sql(`DATE '${date}'`)} AS "v"`)[0].v;
    }

    it('numbers weeks from the one holding January 1st', () => {
        const sundayWeek = (expr: string) => datePartSql('week', expr, 'sunday');
        const mondayWeek = (expr: string) => datePartSql('week', expr, 'monday');

        expect(evaluate(sundayWeek, '2024-01-01')).toBe(1);
        expect(evaluate(sundayWeek, '2024-01-06')).toBe(1); // Saturday
        expect(evaluate(sundayWeek, '2024-01-07')).toBe(2); // Sunday starts week 2
        expect(evaluate(mondayWeek, '2024-01-07')).toBe(1);
        expect(evaluate(mondayWeek, '2024-01-08')).toBe(2); // Monday starts week 2
        expect(evaluate(sundayWeek, '2023-01-01')).toBe(1);
        expect(evaluate(sundayWeek, '2023-01-08')).toBe(2);
        expect(evaluate(mondayWeek, '2023-01-02')).toBe(2);
    });

    it('numbers weekdays from the first day of the week', () => {
        const sunday = (expr: string) => datePartSql('weekday', expr, 'sunday');
        const monday = (expr: string) => datePartSql('weekday', expr, 'monday');

        expect(evaluate(sunday, '2024-01-07')).toBe(1);
        expect(evaluate(sunday, '2024-01-06')).toBe(7);
        expect(evaluate(monday, '2024-01-08')).toBe(1);
        expect(evaluate(monday, '2024-01-07')).toBe(7);
    });

    it('truncates to the start of the week, month and quarter as a DATE', () => {
        const week = (start: 'sunday' | 'monday') => (expr: string) =>
            dateTruncSql('week', expr, 'date', start);

        expect(evaluate(week('sunday'), '2024-03-06')).toBe('2024-03-03');
        expect(evaluate(week('sunday'), '2024-03-03')).toBe('2024-03-03');
        expect(evaluate(week('monday'), '2024-03-06')).toBe('2024-03-04');
        expect(evaluate(week('monday'), '2024-03-03')).toBe('2024-02-26');
        // The leap day
        expect(evaluate((e) => dateTruncSql('quarter', e, 'date', 'sunday'), '2024-02-29')).toBe(
            '2024-01-01',
        );
        expect(evaluate((e) => datePartSql('month', e, 'sunday'), '2024-02-29')).toBe(2);
    });
});
