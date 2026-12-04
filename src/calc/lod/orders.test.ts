// @vitest-environment node
// LODs on fixtures/orders.csv in DuckDB. Expected values come from fixtures/expected, from
// numbers worked out in the docs, or from plain SQL written out by hand in the test (GROUP
// BY and JOIN, no compiler), never from the code under test.
import fs from 'node:fs';
import path from 'node:path';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import type { Row } from '../../compiler/types.ts';
import { ordersDataSource } from '../../spec/examples/orders.ts';
import type { Filter, Scalar, SetField, Sheet } from '../../spec/index.ts';
import {
    calc,
    compileSheet,
    dim,
    listFilter,
    measure,
    rounded,
    sheetOn,
    withCalcs,
} from './testing.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});

afterAll(() => db?.close());

const agg = { defaultAggregation: 'agg' } as const;

function run(calcs: ReturnType<typeof calc>[], parts: Partial<Sheet>) {
    const source = withCalcs(ordersDataSource, ...calcs);
    const { sql } = compileSheet(sheetOn(source, parts), source);
    return rounded(db.run(sql));
}

// Plain SQL, rounded like run()
const query = (sql: string) => rounded(db.run(sql));

function readExpected(name: string): Record<string, Scalar>[] {
    const file = path.resolve(import.meta.dirname, '../../../fixtures/expected', `${name}.json`);
    return JSON.parse(fs.readFileSync(file, 'utf8')).result;
}

const customerSales = calc(
    'customer_sales',
    'Customer Sales',
    '{FIXED [Customer Name] : SUM([Sales])}',
);

describe('fixtures/expected', () => {
    it('fixed-lod-sales-per-customer: one total per customer', () => {
        const rows = run([customerSales], {
            rows: [dim('p1', 'customer_name')],
            columns: [measure('p2', 'customer_sales', 'min')],
        });
        const expected = readExpected('fixed-lod-sales-per-customer');
        expect(rows.map((row) => row.d0)).toEqual(expected.map((row) => row.customer_name));
        rows.forEach((row, i) => {
            expect(row.m0).toBeCloseTo(Number(expected[i].customer_sales), 2);
        });
    });

    it('fixed-lod-customer-cohort-by-year: YEAR of the first order as a dimension', () => {
        const firstOrder = calc(
            'first_order',
            'First Order',
            '{FIXED [Customer Name] : MIN([Order Date])}',
            {
                dataType: 'date',
                role: 'dimension',
                kind: 'discrete',
                defaultAggregation: 'min',
            },
        );
        const rows = run([firstOrder], {
            rows: [dim('p1', 'first_order', { date: { mode: 'part', part: 'year' } })],
            columns: [measure('p2', 'customer_name', 'countd'), measure('p3', 'sales', 'sum')],
        });
        const expected = readExpected('fixed-lod-customer-cohort-by-year');
        expect(rows).toHaveLength(expected.length);
        rows.forEach((row, i) => {
            expect(String(row.d0)).toBe(expected[i].cohort_year);
            expect(row.m0).toBe(expected[i].countd_customers);
            expect(row.m1).toBeCloseTo(Number(expected[i].sum_sales), 2);
        });
    });
});

describe("filters-analytics.md §2.2: FIXED ignores dimension filters, INCLUDE/EXCLUDE don't", () => {
    const fixed = calc('region_sales', 'Region Sales', '{FIXED [Region] : SUM([Sales])}');
    const exclude = calc(
        'region_sales_x',
        'Region Sales (x)',
        '{EXCLUDE [Category] : SUM([Sales])}',
    );
    const view = {
        rows: [dim('p1', 'region')],
        columns: [measure('p2', 'region_sales', 'min'), measure('p3', 'region_sales_x', 'sum')],
    };
    const furniture = (stage: Filter['stage']) => [
        listFilter('f1', 'category', stage, ['Furniture']),
    ];
    const regionTotals = readExpected('sales-by-region').map((row) => row.sum_sales);
    const furnitureTotals = () =>
        query(
            "SELECT region, SUM(sales) AS total FROM dsv_orders WHERE category = 'Furniture' GROUP BY region ORDER BY region",
        ).map((row) => row.total);

    it('Category = Furniture as a dimension filter: FIXED keeps every category', () => {
        const rows = run([fixed, exclude], { ...view, filters: furniture('dimension') });
        expect(rows.map((row) => row.m0)).toEqual(regionTotals);
        expect(rows.map((row) => row.m1)).toEqual(furnitureTotals());
    });

    it('Category = Furniture in context: FIXED only sums Furniture too', () => {
        const rows = run([fixed, exclude], { ...view, filters: furniture('context') });
        expect(rows.map((row) => row.m0)).toEqual(furnitureTotals());
        expect(rows.map((row) => row.m1)).toEqual(furnitureTotals());
    });
});

describe('architecture.md §6.1: a FIXED inside the context, filtered on at step 5', () => {
    it('returns the 5 marks checked with the DuckDB CLI', () => {
        const filters: Filter[] = [
            listFilter('f1', 'segment', 'context', ['Consumer']),
            {
                id: 'f2',
                field: 'customer_sales',
                stage: 'dimension',
                condition: { kind: 'range', min: 500, includeNull: false },
            },
            listFilter('f3', 'category', 'dimension', ['Furniture', 'Technology']),
            {
                id: 'f4',
                field: 'sales',
                stage: 'measure',
                aggregation: 'sum',
                condition: { kind: 'range', min: 100, includeNull: false },
            },
        ];
        const month = { mode: 'trunc', level: 'month' } as const;
        const rows = run([customerSales], {
            columns: [dim('p1', 'order_date', { date: month, kind: 'continuous' })],
            rows: [measure('p2', 'sales', 'sum')],
            layers: [
                {
                    id: 'l1',
                    markType: 'auto',
                    encodings: { color: dim('p3', 'region'), label: [], detail: [], tooltip: [] },
                },
            ],
            filters,
        });
        // Customer Sales isn't on a shelf: the filter alone puts it in the rows stage
        expect(rows).toEqual([
            { d0: '2023-06-01', d1: 'West', m0: 1798 },
            { d0: '2023-07-01', d1: 'North', m0: 145 },
            { d0: '2024-01-01', d1: 'North', m0: 1250 },
            { d0: '2024-05-01', d1: 'West', m0: 143.2 },
            { d0: '2024-12-01', d1: 'West', m0: 290 },
        ]);
    });
});

describe('LODs inside aggregates', () => {
    it('AVG({FIXED [Customer Name] : SUM([Sales])}) averages over the rows', () => {
        const average = calc(
            'avg_customer',
            'Avg Customer',
            'AVG({FIXED [Customer Name] : SUM([Sales])})',
            agg,
        );
        const rows = run([average], {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'avg_customer', 'agg')],
        });
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            query(`
                SELECT o.region, AVG(t.total) AS value
                FROM dsv_orders AS o
                JOIN (SELECT customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS t
                    USING (customer_name)
                GROUP BY o.region ORDER BY o.region`).map((row) => [row.region, row.value]),
        );
    });

    it('AVG({INCLUDE [Customer Name] : SUM([Sales])}) averages over the customers', () => {
        const average = calc(
            'avg_customer',
            'Avg Customer',
            'AVG({INCLUDE [Customer Name] : SUM([Sales])})',
            agg,
        );
        const rows = run([average], {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'avg_customer', 'agg')],
        });
        // Customers with more order lines don't count more
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            query(`
                SELECT region, AVG(total) AS value
                FROM (SELECT region, customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2)
                GROUP BY region ORDER BY region`).map((row) => [row.region, row.value]),
        );
    });

    it('SUM([Sales] / {EXCLUDE [Category] : SUM([Sales])}) runs over the rows', () => {
        const share = calc('share', 'Share', '[Sales] / {EXCLUDE [Category] : SUM([Sales])}');
        const rows = run([share], {
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            columns: [measure('p3', 'share', 'sum')],
        });
        expect(rows.map((row) => [row.d0, row.d1, row.m0])).toEqual(
            query(`
                SELECT o.region, o.category, SUM(o.sales / r.total) AS value
                FROM dsv_orders AS o
                JOIN (SELECT region, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS r USING (region)
                GROUP BY 1, 2 ORDER BY 1, 2`).map((row) => [row.region, row.category, row.value]),
        );
    });

    it('works with no dimensions in the view', () => {
        const average = calc(
            'avg_region',
            'Avg Region',
            'AVG({INCLUDE [Region] : SUM([Sales])})',
            agg,
        );
        const rows = run([average], { columns: [measure('p1', 'avg_region', 'agg')] });
        const regionTotals = readExpected('sales-by-region').map((row) => Number(row.sum_sales));
        const mean = regionTotals.reduce((a, b) => a + b, 0) / regionTotals.length;
        expect(rows).toHaveLength(1);
        expect(rows[0].m0).toBeCloseTo(mean, 4);
    });
});

describe('nested LODs', () => {
    it('{FIXED [Region] : MAX({INCLUDE [Customer Name] : SUM([Sales])})}: the best customer per region', () => {
        const best = calc(
            'best',
            'Best Customer',
            '{FIXED [Region] : MAX({INCLUDE [Customer Name] : SUM([Sales])})}',
        );
        const rows = run([best], {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'best', 'max')],
        });
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            query(`
                SELECT region, MAX(total) AS value
                FROM (SELECT region, customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2)
                GROUP BY region ORDER BY region`).map((row) => [row.region, row.value]),
        );
    });

    it('an EXCLUDE inside an INCLUDE is relative to the INCLUDE', () => {
        // Per region: the average over categories of the category's share of the region
        const share = calc(
            'avg_share',
            'Avg Category Share',
            'AVG({INCLUDE [Category] : SUM([Sales]) / MIN({EXCLUDE [Category] : SUM([Sales])})})',
            agg,
        );
        const rows = run([share], {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'avg_share', 'agg')],
        });
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            query(`
                SELECT c.region, AVG(c.total / r.total) AS value
                FROM (SELECT region, category, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2) AS c
                JOIN (SELECT region, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS r USING (region)
                GROUP BY 1 ORDER BY 1`).map((row) => [row.region, row.value]),
        );
    });

    it('a FIXED as the dimension of a FIXED: customers by how many categories they buy', () => {
        const breadth = '{FIXED [Customer Name] : COUNTD([Category])}';
        const cohort = calc(
            'cohort_size',
            'Cohort Size',
            `{FIXED ${breadth} : COUNTD([Customer Name])}`,
            { dataType: 'integer' },
        );
        const categories = calc('categories', 'Categories', breadth, {
            dataType: 'integer',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        const rows = run([cohort, categories], {
            rows: [dim('p1', 'categories')],
            columns: [measure('p2', 'cohort_size', 'min')],
        });
        const expected = query(`
            SELECT categories, COUNT(*) AS value
            FROM (SELECT customer_name, COUNT(DISTINCT category) AS categories FROM dsv_orders GROUP BY 1)
            GROUP BY 1 ORDER BY 1`);
        expect(expected.length).toBeGreaterThan(1);
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            expected.map((row) => [row.categories, row.value]),
        );
    });
});

describe('date dims', () => {
    // Every order line, from fixed-lod-customer-cohort-by-year.json (all customers)
    const grandTotal = Number(readExpected('fixed-lod-customer-cohort-by-year')[0].sum_sales);
    const cases = [
        ['YEAR([Order Date])', { mode: 'part', part: 'year' }],
        ["DATEPART('year', [Order Date])", { mode: 'part', part: 'year' }],
        ['MONTH([Order Date])', { mode: 'part', part: 'month' }],
        ["DATETRUNC('month', [Order Date])", { mode: 'trunc', level: 'month' }],
        ['[Order Date]', { mode: 'part', part: 'year' }],
    ] as const;

    it.each(cases)('EXCLUDE %s drops the matching date pill from the view', (dimSql, date) => {
        const total = calc('total', 'Total', `AVG({EXCLUDE ${dimSql} : SUM([Sales])})`, agg);
        const rows = run([total], {
            rows: [dim('p1', 'order_date', { date })],
            columns: [measure('p2', 'total', 'agg')],
        });
        expect(rows.length).toBeGreaterThan(1);
        for (const row of rows) expect(row.m0).toBeCloseTo(grandTotal, 2);
    });

    it('EXCLUDE YEAR([Order Date]) keeps a month pill', () => {
        const total = calc(
            'total',
            'Total',
            'AVG({EXCLUDE YEAR([Order Date]) : SUM([Sales])})',
            agg,
        );
        const rows = run([total], {
            rows: [dim('p1', 'order_date', { date: { mode: 'part', part: 'month' } })],
            columns: [measure('p2', 'total', 'agg'), measure('p3', 'sales', 'sum')],
        });
        for (const row of rows) expect(row.m0).toBe(row.m1);
    });
});

describe('nulls', () => {
    it('a null dimension value is its own group in a FIXED (null city)', () => {
        const lines = calc('city_lines', 'City Lines', '{FIXED [City] : COUNT([Order ID])}', {
            dataType: 'integer',
        });
        const rows = run([lines], {
            rows: [dim('p1', 'city')],
            columns: [measure('p2', 'city_lines', 'min')],
        });
        const expected = query(
            'SELECT city, COUNT(order_id) AS value FROM dsv_orders GROUP BY city ORDER BY city NULLS LAST',
        );
        expect(rows.at(-1)).toEqual({ d0: null, m0: expected.at(-1)?.value });
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            expected.map((row) => [row.city, row.value]),
        );
    });

    it('and in an EXCLUDE (null segment)', () => {
        const bySegment = calc(
            'segment_sales',
            'Segment Sales',
            '{EXCLUDE [Region] : SUM([Sales])}',
        );
        const rows = run([bySegment], {
            rows: [dim('p1', 'segment'), dim('p2', 'region')],
            columns: [measure('p3', 'segment_sales', 'sum')],
        });
        const totals = new Map<Scalar, Scalar>(
            query('SELECT segment, SUM(sales) AS total FROM dsv_orders GROUP BY segment').map(
                (row) => [row.segment, row.total],
            ),
        );
        expect(rows.some((row) => row.d0 === null)).toBe(true);
        for (const row of rows) expect(row.m0).toBe(totals.get(row.d0));
    });
});

describe('next to other filters and sorts', () => {
    const regionView = calc('region_view', 'Region (view)', '{EXCLUDE [Category] : SUM([Sales])}');

    it('a measure filter still runs on the marks (HAVING) with a view LOD in the query', () => {
        const rows: Row[] = run([regionView], {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'region_view', 'sum')],
            filters: [
                {
                    id: 'f1',
                    field: 'sales',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 3000, includeNull: false },
                },
            ],
        });
        const expected = readExpected('sales-by-region').filter(
            (row) => Number(row.sum_sales) >= 3000,
        );
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            expected.map((row) => [row.region, row.sum_sales]),
        );
    });

    it('a header sorted by a field keeps working', () => {
        const rows = run([regionView], {
            rows: [
                dim('p1', 'region', {
                    sort: { by: 'field', field: 'sales', aggregation: 'sum', direction: 'desc' },
                }),
            ],
            columns: [measure('p2', 'region_view', 'sum')],
        });
        const totals = new Map(
            readExpected('sales-by-region').map((row) => [row.region, row.sum_sales]),
        );
        for (const row of rows) expect(row.m0).toBe(totals.get(row.d0));
    });
});

// #67's set CTEs and the FIXED CTEs share step 4: both read ctx, and the sets come first
describe('next to a Top N set', () => {
    const topCustomers: SetField = {
        id: 'top_customers',
        name: 'Top Customers',
        source: 'set',
        of: 'customer_name',
        definition: { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'countd',
    };
    const source = withCalcs(
        { ...ordersDataSource, fields: [...ordersDataSource.fields, topCustomers] },
        customerSales,
        calc('set_sales', 'Set Sales', '{FIXED [Top Customers] : SUM([Sales])}'),
    );
    const compileOn = (parts: Partial<Sheet>) => compileSheet(sheetOn(source, parts), source).sql;
    const stepFour = (sql: string) =>
        [...sql.matchAll(/^("?[$\w]+"?) AS \($/gm)]
            .map((match) => match[1])
            .filter((name) => name.includes('$set_') || name.startsWith('lod_'));

    // duckdb: the top 3 customers by SUM(sales), with that sum
    const topThree = () =>
        query(`
            SELECT customer_name, SUM(sales) AS total FROM dsv_orders
            GROUP BY 1 ORDER BY total DESC LIMIT 3`)
            .map((row) => [row.customer_name, row.total])
            .sort();

    it('a set filter keeps the top customers, each with their FIXED total', () => {
        const sql = compileOn({
            rows: [dim('p1', 'customer_name')],
            columns: [measure('p2', 'customer_sales', 'min')],
            filters: [
                {
                    id: 'f1',
                    field: 'top_customers',
                    stage: 'dimension',
                    condition: { kind: 'list', values: [true], exclude: false },
                },
            ],
        });
        expect(stepFour(sql)).toEqual([`"$set_top_customers"`, expect.stringMatching(/^lod_/)]);
        const rows = rounded(db.run(sql)).map((row) => [row.d0, row.m0]);
        expect(rows.sort()).toEqual(topThree());
    });

    it('a FIXED can be grouped by the set', () => {
        const sql = compileOn({
            rows: [dim('p1', 'top_customers')],
            columns: [measure('p2', 'set_sales', 'min')],
        });
        expect(stepFour(sql)).toEqual([`"$set_top_customers"`, expect.stringMatching(/^lod_/)]);
        const rows = rounded(db.run(sql));
        const inTotal = topThree().reduce((sum, [, total]) => sum + Number(total), 0);
        const [all] = query('SELECT SUM(sales) AS total FROM dsv_orders');
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            rounded([
                { set: 'In', total: inTotal },
                { set: 'Out', total: Number(all.total) - inTotal },
            ]).map((row) => [row.set, row.total]),
        );
    });
});
