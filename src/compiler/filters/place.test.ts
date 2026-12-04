// Where each filter lands in the CTE chain, the SQL it becomes, and what it reports when it
// can't be placed. DuckDB runs these in variants.test.ts and orderOfOperations.test.ts.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { DataSource, Filter, FilterCondition, Sheet } from '../../spec/index.ts';
import { compile } from '../compile.ts';
import { compileOk, normalizeSql } from '../testing.ts';
import type { CompileOptions } from '../types.ts';
import { extractFilterPredicates } from './place.ts';

const view: Partial<Sheet> = {
    rows: [{ id: 'p1', field: 'region' }],
    columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
};

function sqlWith(filters: Filter[], options: CompileOptions = {}) {
    const result = compileOk(
        ordersSheet('sheet1', 'Test', { ...view, filters }),
        ordersDataSource,
        options,
    );
    return normalizeSql(result.sql);
}

function diagnosticsWith(filters: Filter[], options: CompileOptions = {}, dataSource?: DataSource) {
    const result = compile(
        ordersSheet('sheet1', 'Test', { ...view, filters }),
        dataSource ?? ordersDataSource,
        options,
    );
    return result.diagnostics.map((d) => `${d.severity} ${d.path.join('.')}: ${d.message}`);
}

const filter = (
    field: string,
    stage: Filter['stage'],
    condition: FilterCondition,
    extra: Partial<Filter> = {},
): Filter => ({ id: 'f1', field, stage, condition, ...extra });

const marks = (from: string, extra = '') =>
    `marks AS (SELECT "region" AS "d0", SUM("sales") AS "m0" FROM ${from} GROUP BY ALL${extra})`;
const tail = 'SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST';

describe('placing filters in the chain', () => {
    it('a dimension filter becomes WHERE in dimf', () => {
        expect(
            sqlWith([
                filter('region', 'dimension', {
                    kind: 'list',
                    values: ['West', null],
                    exclude: false,
                }),
            ]),
        ).toBe(
            normalizeSql(
                `WITH dimf AS (SELECT * FROM "dsv_orders" WHERE ("region" IN ('West') OR "region" IS NULL)), ` +
                    `${marks('dimf')} ${tail}`,
            ),
        );
    });

    it('an excluded list is null-safe, so null rows stay', () => {
        expect(
            sqlWith([
                filter('region', 'dimension', { kind: 'list', values: ['West'], exclude: true }),
            ]),
        ).toContain(`WHERE (NOT COALESCE("region" IN ('West'), FALSE))`);
    });

    it('a measure filter becomes HAVING on the marks', () => {
        expect(
            sqlWith([
                filter(
                    'sales',
                    'measure',
                    { kind: 'range', min: 10, max: 99.5, includeNull: false },
                    {
                        aggregation: 'avg',
                    },
                ),
            ]),
        ).toBe(
            normalizeSql(
                `WITH ${marks('"dsv_orders"', ' HAVING (AVG("sales") >= 10 AND AVG("sales") <= 99.5)')} ${tail}`,
            ),
        );
    });

    it('a measure on "All values" (no aggregation) filters rows', () => {
        expect(
            sqlWith([filter('profit', 'dimension', { kind: 'range', max: 0, includeNull: true })]),
        ).toContain(
            `dimf AS (SELECT * FROM "dsv_orders" WHERE (("profit" <= 0) OR "profit" IS NULL))`,
        );
    });

    it('Top N: a step 4 CTE over ctx, and membership in dimf', () => {
        const sql = sqlWith([
            filter(
                'segment',
                'context',
                { kind: 'list', values: ['Consumer'], exclude: false },
                { id: 'f0' },
            ),
            filter('region', 'dimension', {
                kind: 'topN',
                direction: 'bottom',
                n: 2,
                by: 'profit',
                aggregation: 'sum',
            }),
        ]);
        expect(sql).toBe(
            normalizeSql(
                `WITH ctx AS (SELECT * FROM "dsv_orders" WHERE ("segment" IN ('Consumer'))), ` +
                    `filter_1 AS (SELECT "region" AS "$member" FROM ctx GROUP BY ALL ` +
                    `ORDER BY SUM("profit") ASC NULLS LAST, "$member" ASC NULLS LAST LIMIT 2), ` +
                    `dimf AS (SELECT * FROM ctx WHERE (EXISTS (SELECT 1 FROM filter_1 AS "members" ` +
                    `WHERE "members"."$member" IS NOT DISTINCT FROM "region"))), ` +
                    `${marks('dimf')} ${tail}`,
            ),
        );
    });

    it('a Top N in context is a subquery over the data source', () => {
        expect(
            sqlWith([
                filter('region', 'context', {
                    kind: 'topN',
                    direction: 'top',
                    n: 1,
                    by: 'sales',
                    aggregation: 'sum',
                }),
            ]),
        ).toContain(
            'ctx AS (SELECT * FROM "dsv_orders" WHERE (EXISTS (SELECT 1 FROM (SELECT "region" AS "$member" FROM "dsv_orders"',
        );
    });

    it('a condition by field is a step 4 CTE with HAVING', () => {
        expect(
            sqlWith([
                filter('region', 'dimension', {
                    kind: 'compare',
                    by: 'sales',
                    aggregation: 'sum',
                    op: '>',
                    value: 3000,
                }),
            ]),
        ).toContain(
            'filter_0 AS (SELECT "region" AS "$member" FROM "dsv_orders" GROUP BY ALL HAVING SUM("sales") > 3000)',
        );
    });

    it('a wildcard escapes LIKE characters and matches case-insensitively', () => {
        expect(
            sqlWith([
                filter('region', 'dimension', {
                    kind: 'wildcard',
                    mode: 'startsWith',
                    pattern: "50%_o'k\\",
                    exclude: false,
                }),
            ]),
        ).toContain(`WHERE ("region" ILIKE '50\\%\\_o''k\\\\%' ESCAPE '\\')`);
    });

    it('a relative date compares against two fixed dates worked out from now', () => {
        expect(
            sqlWith(
                [
                    filter('order_date', 'dimension', {
                        kind: 'relativeDate',
                        unit: 'quarter',
                        mode: 'previous',
                        includeNull: false,
                    }),
                ],
                { now: '2024-05-20' },
            ),
        ).toContain(
            `WHERE ("order_date" >= DATE '2024-01-01' AND "order_date" < DATE '2024-04-01')`,
        );
    });

    it('a formula is compiled from the calc language, divisions null-safe', () => {
        expect(
            sqlWith([
                filter(
                    'profit',
                    'measure',
                    { kind: 'formula', formula: 'SUM([Profit]) / SUM([Sales]) >= 0.1' },
                    {
                        aggregation: 'sum',
                    },
                ),
            ]),
        ).toContain('HAVING (((SUM("profit") / NULLIF(SUM("sales"), 0)) >= CAST(0.1 AS DOUBLE)))');
    });

    it('a table calc filter reads a marks column, adding a hidden one when needed', () => {
        const sheet = ordersSheet('sheet1', 'Test', {
            ...view,
            filters: [
                filter('region', 'tableCalc', { kind: 'list', values: ['West'], exclude: true }),
                filter(
                    'profit',
                    'tableCalc',
                    { kind: 'range', min: 0, includeNull: false },
                    {
                        id: 'f2',
                        aggregation: 'sum',
                    },
                ),
            ],
        });
        const result = compileOk(sheet, ordersDataSource);
        expect(normalizeSql(result.sql)).toContain('SUM("sales") AS "m0", SUM("profit") AS "t1"');
        expect(result.plan.post).toEqual([
            {
                kind: 'tableCalcFilter',
                filter: 'f1',
                column: 'd0',
                keep: { kind: 'list', values: ['West'], exclude: true },
            },
            {
                kind: 'tableCalcFilter',
                filter: 'f2',
                column: 't1',
                keep: { kind: 'range', min: 0, includeNull: false },
            },
        ]);
    });

    it('extract filter predicates for src/data', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            extractFilters: [
                {
                    id: 'x1',
                    field: 'region',
                    condition: { kind: 'list', values: ['West'], exclude: false },
                },
                {
                    id: 'x2',
                    field: 'order_date',
                    date: { mode: 'part', part: 'year' },
                    condition: { kind: 'range', min: 2024, includeNull: false },
                },
            ],
        };
        expect(extractFilterPredicates(dataSource)).toEqual({
            predicates: [`"region" IN ('West')`, `year("order_date") >= 2024`],
            diagnostics: [],
        });
    });
});

describe('filters that can not be placed', () => {
    it('a relative date without now', () => {
        expect(
            diagnosticsWith([
                filter('order_date', 'dimension', {
                    kind: 'relativeDate',
                    unit: 'day',
                    mode: 'lastN',
                    n: 7,
                    includeNull: false,
                }),
            ]),
        ).toEqual(["error filters.0: Relative dates need today's date (CompileOptions.now)"]);
    });

    it('a parameter without a value, and a Top N that is not a whole number', () => {
        expect(
            diagnosticsWith(
                [
                    filter('sales', 'dimension', {
                        kind: 'range',
                        min: { parameter: 'gone' },
                        includeNull: false,
                    }),
                    filter(
                        'region',
                        'dimension',
                        {
                            kind: 'topN',
                            direction: 'top',
                            n: { parameter: 'half' },
                            by: 'sales',
                            aggregation: 'sum',
                        },
                        { id: 'f2' },
                    ),
                ],
                {
                    parameters: [
                        {
                            id: 'half',
                            name: 'Half',
                            dataType: 'float',
                            value: 1.5,
                            allowed: { kind: 'all' },
                        },
                    ],
                },
            ),
        ).toEqual([
            'error filters.0: Parameter "gone" has no value',
            'error filters.1: Top N needs a whole number, not "1.5"',
        ]);
    });

    it('a value that is not a date, on a date field', () => {
        expect(
            diagnosticsWith([
                filter('order_date', 'dimension', {
                    kind: 'list',
                    values: ["2024'; DROP"],
                    exclude: false,
                }),
            ]),
        ).toEqual([`error filters.0: "2024'; DROP" is not a date (yyyy-mm-dd)`]);
    });

    it('conditions in the wrong stage', () => {
        expect(
            diagnosticsWith([
                filter(
                    'sales',
                    'measure',
                    { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
                    {
                        aggregation: 'sum',
                    },
                ),
                filter(
                    'region',
                    'tableCalc',
                    { kind: 'formula', formula: "[Region] = 'West'" },
                    { id: 'f2' },
                ),
                filter(
                    'region',
                    'dimension',
                    { kind: 'formula', formula: 'SUM([Sales]) + 1' },
                    { id: 'f3' },
                ),
            ]),
        ).toEqual([
            'error filters.0: A topN condition runs on a dimension filter',
            'error filters.2: A filter formula must be true or false',
            "error filters.1: A formula condition can't be used on a table calc filter",
        ]);
    });

    it('a filter on a quick table calc tests the calc (#23), after it ran', () => {
        const percent = filter(
            'sales',
            'tableCalc',
            { kind: 'range', min: 0, includeNull: false },
            {
                aggregation: 'sum',
                tableCalc: { quick: { type: 'percentOfTotal' }, compute: { using: 'tableDown' } },
            },
        );
        const result = compileOk(
            ordersSheet('sheet1', 'Test', { ...view, filters: [percent] }),
            ordersDataSource,
        );
        expect(result.plan.post.map((step) => step.kind)).toEqual(['tableCalc', 'tableCalcFilter']);
        expect(result.plan.post[1]).toMatchObject({ column: '$tc_filter:f1' });
    });

    it('a formula that does not parse, or is not true or false', () => {
        expect(
            diagnosticsWith([
                filter('region', 'dimension', { kind: 'formula', formula: '[Region] = ' }),
                filter(
                    'region',
                    'dimension',
                    { kind: 'formula', formula: 'SUM([Sales])' },
                    {
                        id: 'f2',
                    },
                ),
            ]).map((line) => line.split(':')[0]),
        ).toEqual(['error filters.0', 'error filters.1']);
    });
});
