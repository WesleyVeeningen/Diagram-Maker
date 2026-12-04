// @vitest-environment node
// Calculated field pills through compile() (the addRowCalcs hook and AGG measures), and the
// SQL it makes run in DuckDB
import { compile } from '../../compiler/compile.ts';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import { compileOk, normalizeSql } from '../../compiler/testing.ts';
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { CalcField, DataSource, Field, Parameter, Sheet } from '../../spec/index.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});

afterAll(() => db?.close());

function calc(id: string, name: string, formula: string, extra: Partial<CalcField> = {}): Field {
    return {
        id,
        name,
        source: 'calc',
        formula,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'sum',
        ...extra,
    };
}

const calcs: Field[] = [
    calc('ratio', 'Profit Ratio', 'SUM([Profit]) / SUM([Sales])', { defaultAggregation: 'agg' }),
    calc('margin', 'Margin', '[Profit] / [Sales]'),
    calc('big', 'Big Sale', '[Sales] >= 200', {
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'countd',
    }),
    calc('ship_days', 'Days to Ship', "DATEDIFF('day', [Order Date], [Ship Date])", {
        dataType: 'integer',
    }),
    calc('lod', 'Region Sales', '{FIXED [Region] : SUM([Sales])}'),
    calc('running', 'Running', 'RUNNING_SUM(SUM([Sales]))', { defaultAggregation: 'agg' }),
    calc('scaled', 'Scaled', '[Sales] * [Parameters].[Factor]'),
    {
        id: 'margin_bin',
        name: 'Margin (bin)',
        source: 'bin',
        of: 'margin',
        size: 0.1,
        dataType: 'float',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'countd',
    },
];

const dataSource: DataSource = {
    ...ordersDataSource,
    fields: [...ordersDataSource.fields, ...calcs],
};

const factor: Parameter = {
    id: 'factor',
    name: 'Factor',
    dataType: 'integer',
    value: 3,
    allowed: { kind: 'all' },
};

const sheetWith = (parts: Partial<Sheet>) => ordersSheet('sheet1', 'Calcs', parts);

function diagnosticsOf(parts: Partial<Sheet>) {
    return compile(sheetWith(parts), dataSource).diagnostics.map(
        (d) => `${d.severity} ${d.path.join('.')}: ${d.message}`,
    );
}

describe('calculated fields in compile()', () => {
    it('puts an aggregate calc in the marks SELECT, at the view level of detail', () => {
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'category' }],
                columns: [{ id: 'p2', field: 'ratio', aggregation: 'agg' }],
            }),
            dataSource,
        );
        expect(normalizeSql(result.sql)).toBe(
            normalizeSql(`WITH marks AS (
                SELECT "category" AS "d0", (SUM("profit") / NULLIF(SUM("sales"), 0)) AS "m0"
                FROM "dsv_orders"
                GROUP BY ALL
            ) SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST`),
        );
        const column = result.plan.columns[1];
        expect(column).toMatchObject({ caption: 'AGG(Profit Ratio)', dataType: 'float' });
        expect(db.run(result.sql ?? '').map((row) => row.d0)).toEqual([
            'Furniture',
            'Office Supplies',
            'Technology',
        ]);
    });

    it('adds row-level calcs to the rows stage by id, and aggregates them there', () => {
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'big' }],
                columns: [{ id: 'p2', field: 'margin', aggregation: 'avg' }],
            }),
            dataSource,
        );
        expect(normalizeSql(result.sql)).toBe(
            normalizeSql(`WITH rows AS (
                SELECT "dsv_orders".*, ("profit" / NULLIF("sales", 0)) AS "margin",
                    ("sales" >= 200) AS "big"
                FROM "dsv_orders"
            ), marks AS (
                SELECT "big" AS "d0", AVG("margin") AS "m0"
                FROM rows
                GROUP BY ALL
            ) SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST`),
        );
        const rows = db.run(result.sql ?? '');
        expect(rows.map((row) => row.d0)).toEqual([false, true]);
    });

    it('computes the calc a bin reads in the rows stage', () => {
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'margin_bin' }],
                columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            }),
            dataSource,
        );
        expect(normalizeSql(result.sql)).toContain('AS "margin" FROM "dsv_orders"');
        expect(normalizeSql(result.sql)).toContain('FLOOR("margin" / 0.1) * 0.1 AS "d0"');
        const total = db.run(result.sql ?? '').reduce((sum, row) => sum + Number(row.m0), 0);
        expect(total).toBeCloseTo(15997.75, 2);
    });

    it('shares one rows column between pills that read the same calc', () => {
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'ship_days', role: 'dimension', kind: 'discrete' }],
                columns: [{ id: 'p2', field: 'ship_days', aggregation: 'avg' }],
            }),
            dataSource,
        );
        expect(result.sql?.match(/AS "ship_days"/g)).toHaveLength(1);
        expect(db.run(result.sql ?? '').at(-1)).toMatchObject({ d0: null, m0: null });
    });

    it('reads parameters passed in the options', () => {
        const sheet = sheetWith({ columns: [{ id: 'p1', field: 'scaled', aggregation: 'sum' }] });
        const result = compileOk(sheet, dataSource, { parameters: [factor] });
        expect(result.sql).toContain('("sales" * 3) AS "scaled"');
        expect(db.run(result.sql ?? '')[0].m0).toBeCloseTo(15997.75 * 3, 2);

        expect(compile(sheet, dataSource).diagnostics.map((d) => d.message)).toEqual([
            '"Scaled": Unknown parameter [Parameters].[Factor].',
        ]);
    });

    it('reports calc errors on the pill that uses the calc', () => {
        expect(
            diagnosticsOf({
                rows: [{ id: 'p1', field: 'lod', aggregation: 'sum' }],
                columns: [{ id: 'p2', field: 'running', aggregation: 'agg' }],
            }),
        ).toEqual([
            'error columns.0: "Running": Table calculations like RUNNING_SUM aren\'t supported yet.',
            'error rows.0: "Region Sales": Level of detail expressions aren\'t supported yet.',
        ]);
    });

    it('only reads an aggregate calc as AGG, and only an aggregate calc as AGG', () => {
        expect(
            diagnosticsOf({
                rows: [{ id: 'p1', field: 'ratio', aggregation: 'sum' }],
                columns: [{ id: 'p2', field: 'margin', aggregation: 'agg' }],
            }),
        ).toEqual([
            'error columns.0: "Margin" can only be aggregated by its own calc',
            'error rows.0: "Profit Ratio" aggregates itself, so it can only be AGG',
        ]);
        expect(diagnosticsOf({ rows: [{ id: 'p1', field: 'ratio', role: 'dimension' }] })).toEqual([
            'error rows.0: "Profit Ratio" aggregates itself, so it can only be AGG',
        ]);
    });
});
