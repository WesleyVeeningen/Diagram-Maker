// @vitest-environment node
// Sorting headers: data source order, alphabetic, manual, by field and nested. Checked on
// the SQL, on assemble() with hand-made rows, and in DuckDB against fixtures/orders.csv.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import { MEASURE_NAMES, type Pill, type Sheet, type Sort } from '../../spec/index.ts';
import { assemble } from '../assemble.ts';
import { compile } from '../compile.ts';
import { openOrders } from '../duckdbTesting.ts';
import { compileOk, normalizeSql, table } from '../testing.ts';
import type { Row } from '../types.ts';

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders');
});

afterAll(() => db?.close());

const bySales = (by: 'field' | 'nested', direction: 'asc' | 'desc' = 'desc'): Sort => ({
    by,
    field: 'sales',
    aggregation: 'sum',
    direction,
});

function sheetWith(rows: Pill[], parts: Partial<Sheet> = {}) {
    return ordersSheet('sheet1', 'Sorted', {
        rows,
        columns: [{ id: 'p9', field: 'sales', aggregation: 'sum' }],
        ...parts,
    });
}

function runSheet(sheet: Sheet) {
    const compiled = compileOk(sheet, ordersDataSource);
    const rows = db.run(compiled.sql ?? '');
    return { compiled, rows, grid: assemble(compiled, rows) };
}

// SUM(sales) per key, from the raw rows
function salesBy(key: (row: Row) => string) {
    const totals = new Map<string, number>();
    for (const row of orders) {
        totals.set(key(row), (totals.get(key(row)) ?? 0) + Number(row.sales ?? 0));
    }
    return totals;
}

describe('the SQL of a sort', () => {
    it('a field sort is a CTE over the filtered rows, looked up per mark', () => {
        const sheet = sheetWith([{ id: 'p1', field: 'region', sort: bySales('field') }], {
            filters: [
                {
                    id: 'f1',
                    field: 'category',
                    stage: 'dimension',
                    condition: { kind: 'list', values: ['Furniture'], exclude: false },
                },
            ],
        });
        const result = compileOk(sheet, ordersDataSource);
        expect(normalizeSql(result.sql)).toBe(
            normalizeSql(
                `WITH dimf AS (SELECT * FROM "dsv_orders" WHERE ("category" IN ('Furniture'))), ` +
                    `sort_0 AS (SELECT "region" AS "$key0", SUM("sales") AS "$value" FROM dimf GROUP BY ALL), ` +
                    `marks AS (SELECT "region" AS "d0", SUM("sales") AS "m0", ` +
                    `(SELECT sort_0."$value" FROM sort_0 WHERE sort_0."$key0" IS NOT DISTINCT FROM "region") AS "s0" ` +
                    `FROM dimf GROUP BY ALL) ` +
                    `SELECT * FROM marks ORDER BY "s0" DESC NULLS LAST, "d0" ASC NULLS LAST`,
            ),
        );
        expect(result.paneLayout.rows.headers[0]).toMatchObject({
            sortColumn: 's0',
            direction: 'desc',
        });
        expect(result.diagnostics).toEqual([]);
    });

    it('a manual sort orders by position in the list', () => {
        const sheet = sheetWith([
            {
                id: 'p1',
                field: 'segment',
                sort: { by: 'manual', values: ['Home Office', 'Consumer'] },
            },
        ]);
        expect(compileOk(sheet, ordersDataSource).sql).toContain(
            `ORDER BY CASE WHEN "d0" IS NOT DISTINCT FROM 'Home Office' THEN 0 ` +
                `WHEN "d0" IS NOT DISTINCT FROM 'Consumer' THEN 1 ELSE 2 END ASC, "d0" ASC NULLS LAST`,
        );
    });

    it('Measure Names keeps the Measure Values order and warns on a field sort', () => {
        const sheet = ordersSheet('sheet1', 'Names', {
            rows: [{ id: 'p1', field: MEASURE_NAMES, sort: bySales('field') }],
            measureValues: [
                { id: 'p2', field: 'sales', aggregation: 'sum' },
                { id: 'p3', field: 'profit', aggregation: 'sum' },
            ],
        });
        const result = compile(sheet, ordersDataSource);
        expect(result.diagnostics.map((d) => d.message)).toEqual([
            'Measure Names can only be sorted by hand',
        ]);
    });

    it('a sort field that does not exist is an error', () => {
        const sheet = sheetWith([
            { id: 'p1', field: 'region', sort: { ...bySales('field'), field: 'gone' } as Sort },
        ]);
        expect(compile(sheet, ordersDataSource).ok).toBe(false);
    });
});

describe('assemble() orders headers', () => {
    it('manual: listed members first, the rest ascending, null last', () => {
        const sheet = sheetWith([
            {
                id: 'p1',
                field: 'segment',
                sort: { by: 'manual', values: ['Home Office', 'Consumer'] },
            },
        ]);
        const result = compileOk(sheet, ordersDataSource);
        const grid = assemble(
            result,
            table(
                ['d0', 'm0'],
                [
                    ['Consumer', 1],
                    [null, 2],
                    ['Corporate', 3],
                    ['Home Office', 4],
                ],
            ),
        );
        expect(grid.rows.map((line) => line.tuple)).toEqual([
            ['Home Office'],
            ['Consumer'],
            ['Corporate'],
            [null],
        ]);
    });

    it('by field: by the sort value, ties by member', () => {
        const result = compileOk(
            sheetWith([{ id: 'p1', field: 'region', sort: bySales('field') }]),
            ordersDataSource,
        );
        const grid = assemble(
            result,
            table(
                ['d0', 'm0', 's0'],
                [
                    ['East', 1, 5],
                    ['North', 1, 9],
                    ['South', 1, 5],
                    ['West', 1, null],
                ],
            ),
        );
        expect(grid.rows.map((line) => line.tuple)).toEqual([
            ['North'],
            ['East'],
            ['South'],
            ['West'],
        ]);
    });
});

describe('sorts in DuckDB', () => {
    it('by field: regions by total sales, highest first', () => {
        const { grid } = runSheet(
            sheetWith([{ id: 'p1', field: 'region', sort: bySales('field') }]),
        );
        const totals = salesBy((row) => String(row.region));
        const expected = [...totals].sort((a, b) => b[1] - a[1]).map(([region]) => [region]);
        expect(grid.rows.map((line) => line.tuple)).toEqual(expected);
    });

    it('by field on an inner level: the same category order in every region', () => {
        const { grid } = runSheet(
            sheetWith([
                { id: 'p1', field: 'region' },
                { id: 'p2', field: 'category', sort: bySales('field', 'asc') },
            ]),
        );
        const totals = salesBy((row) => String(row.category));
        const order = [...totals].sort((a, b) => a[1] - b[1]).map(([category]) => category);
        for (const header of grid.rowHeaders) {
            const categories = header.children.map((child) => child.value);
            expect(categories).toEqual(order.filter((category) => categories.includes(category)));
        }
    });

    it('nested: each region sorts its own categories', () => {
        const { grid, rows } = runSheet(
            sheetWith([
                { id: 'p1', field: 'region' },
                { id: 'p2', field: 'category', sort: bySales('nested') },
            ]),
        );
        const totals = salesBy((row) => `${row.region}|${row.category}`);
        for (const header of grid.rowHeaders) {
            const categories = header.children.map((child) => String(child.value));
            const values = categories.map(
                (category) => totals.get(`${header.value}|${category}`) ?? 0,
            );
            expect(values).toEqual([...values].sort((a, b) => b - a));
        }
        // The query itself comes back in that order too
        expect(rows.map((row) => row.d0)).toEqual(grid.rows.map((line) => line.tuple[0]));
    });

    it('nested and field sorts differ when regions disagree', () => {
        const field = runSheet(
            sheetWith([
                { id: 'p1', field: 'region' },
                { id: 'p2', field: 'sub_category', sort: bySales('field') },
            ]),
        );
        const nested = runSheet(
            sheetWith([
                { id: 'p1', field: 'region' },
                { id: 'p2', field: 'sub_category', sort: bySales('nested') },
            ]),
        );
        expect(nested.grid.rows.map((line) => line.tuple)).not.toEqual(
            field.grid.rows.map((line) => line.tuple),
        );
    });

    it('alphabetic descending and a field sort on crossed headers (Show Empty)', () => {
        const { grid } = runSheet(
            sheetWith(
                [
                    { id: 'p1', field: 'region', sort: { by: 'alphabetic', direction: 'desc' } },
                    { id: 'p2', field: 'category', sort: bySales('field') },
                ],
                { options: { ...ordersSheet('x', 'x', {}).options, showEmptyRows: true } },
            ),
        );
        const totals = salesBy((row) => String(row.category));
        const categories = [...totals].sort((a, b) => b[1] - a[1]).map(([category]) => category);
        expect(grid.rowHeaders.map((header) => header.value)).toEqual([
            'West',
            'South',
            'North',
            'East',
        ]);
        expect(grid.rowHeaders[0].children.map((child) => child.value)).toEqual(categories);
    });

    it('a field sort sees the dimension filters', () => {
        const { grid } = runSheet(
            sheetWith([{ id: 'p1', field: 'region', sort: bySales('field') }], {
                filters: [
                    {
                        id: 'f1',
                        field: 'category',
                        stage: 'dimension',
                        condition: { kind: 'list', values: ['Furniture'], exclude: false },
                    },
                ],
            }),
        );
        // Furniture sales: West 1,535.20, East 955.50, South 929.80, North 441.50
        expect(grid.rows.map((line) => line.tuple[0])).toEqual(['West', 'East', 'South', 'North']);
    });
});

it('a discrete measure header is not sorted by a field', () => {
    const sheet = ordersSheet('sheet1', 'Measure header', {
        rows: [
            {
                id: 'p1',
                field: 'quantity',
                aggregation: 'sum',
                kind: 'discrete',
                sort: { by: 'field', field: 'sales', aggregation: 'sum', direction: 'desc' },
            },
        ],
    });
    const result = compileOk(sheet, ordersDataSource);
    expect(result.diagnostics.map((d) => d.message)).toEqual([
        'Only dimensions can be sorted by a field',
    ]);
    expect(result.sql).not.toContain('sort_0');
    expect(result.sql).not.toContain('"s0"');
});
