// compile()'s rules beyond the worked examples: shelf shapes, Marks card pills, dates,
// aggregations, and the diagnostics for things later issues build
import { ordersDataSource, ordersSheet } from '../spec/examples/orders.ts';
import {
    MEASURE_NAMES,
    MEASURE_VALUES,
    type DataSource,
    type Field,
    type Sheet,
} from '../spec/index.ts';
import { assemble } from './assemble.ts';
import { compile } from './compile.ts';
import { compileOk, marksQuery, normalizeSql, table } from './testing.ts';

function sheetWith(parts: Partial<Sheet>): Sheet {
    return ordersSheet('sheet1', 'Test', parts);
}

function diagnosticsOf(parts: Partial<Sheet>, dataSource: DataSource = ordersDataSource) {
    const result = compile(sheetWith(parts), dataSource);
    return result.diagnostics.map((d) => `${d.severity} ${d.path.join('.')}: ${d.message}`);
}

function withFields(...fields: Field[]): DataSource {
    return { ...ordersDataSource, fields: [...ordersDataSource.fields, ...fields] };
}

const card = (encodings: Partial<Sheet['layers'][0]['encodings']>, id = 'l1') => ({
    id,
    markType: 'auto' as const,
    encodings: { label: [], detail: [], tooltip: [], ...encodings },
});

describe('compile: shelves', () => {
    it('gives an empty sheet no query and an empty layout', () => {
        const result = compileOk(sheetWith({}), ordersDataSource);
        expect(result.sql).toBeNull();
        expect(result.plan.algebra).toEqual({ x: { op: 'empty' }, y: { op: 'empty' } });
        expect(result.paneLayout.layers.map((layer) => layer.markType)).toEqual(['text']);

        const grid = assemble(result, []);
        expect(grid.panes).toEqual([{ row: 0, col: 0, marks: [], xAxes: [], yAxes: [] }]);
    });

    it('refuses a discrete pill after a continuous one (no guessing, risk R1)', () => {
        expect(
            diagnosticsOf({
                columns: [
                    { id: 'p1', field: 'sales', aggregation: 'sum' },
                    { id: 'p2', field: 'region' },
                ],
            }),
        ).toEqual(['error columns.1: Put discrete fields before continuous fields on Columns']);
    });

    it('needs a continuous pill right before a dual axis', () => {
        expect(
            diagnosticsOf({
                rows: [{ id: 'p1', field: 'sales', dualAxis: { synchronized: true } }],
            }),
        ).toEqual(['error rows.0: Dual axis needs one continuous field right before it']);

        // Three measures can't share one dual axis
        expect(
            diagnosticsOf({
                rows: [
                    { id: 'p1', field: 'sales' },
                    { id: 'p2', field: 'profit', dualAxis: { synchronized: false } },
                    { id: 'p3', field: 'quantity', dualAxis: { synchronized: false } },
                ],
            }),
        ).toEqual(['error rows.2: Dual axis needs one continuous field right before it']);
    });

    it('reports a pill whose field is gone', () => {
        expect(diagnosticsOf({ rows: [{ id: 'p1', field: 'nope' }] })).toEqual([
            'error rows.0: Field "nope" doesn\'t exist',
        ]);
    });

    it('only takes discrete pills on Pages', () => {
        expect(
            diagnosticsOf({
                pages: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'year' } }],
            }),
        ).toEqual(['error pages.0: Pages only takes discrete fields']);
    });

    it('turns a discrete measure into headers, aggregated but not grouped by', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'sales', aggregation: 'sum', kind: 'discrete' }],
                rows: [{ id: 'p2', field: 'region' }],
            }),
            ordersDataSource,
        );
        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "region" AS "d0", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL',
                '"d0" ASC NULLS LAST, "m0" ASC NULLS LAST',
            ),
        );
        expect(result.plan.lod).toEqual(['d0']);
        expect(result.paneLayout.columns.headers[0].column).toBe('m0');
    });

    it('puts a continuous dimension in the GROUP BY and on an axis without zero', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'quantity', role: 'dimension', kind: 'continuous' }],
                rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            }),
            ordersDataSource,
        );
        expect(result.plan.lod).toEqual(['d0']);
        expect(result.paneLayout.columns.axes[0].pills[0].includeZero).toBe(false);

        const grid = assemble(
            result,
            table(
                ['d0', 'm0'],
                [
                    [3, 10],
                    [7, 20],
                ],
            ),
        );
        expect(grid.axes[0].domain).toEqual([3, 7]);
    });

    it('shares one column between pills that ask for the same thing', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'region' }],
                rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
                layers: [
                    card({
                        color: { id: 'p3', field: 'region' },
                        label: [
                            { id: 'p4', field: 'sales', aggregation: 'sum' },
                            { id: 'p5', field: 'sales', aggregation: 'avg' },
                        ],
                    }),
                ],
            }),
            ordersDataSource,
        );
        expect(result.plan.columns.map((c) => [c.name, c.sql, c.pills])).toEqual([
            ['d0', '"region"', ['p1', 'p3']],
            ['m0', 'SUM("sales")', ['p2', 'p4']],
            ['m1', 'AVG("sales")', ['p5']],
        ]);
    });

    it('reads columns by field id, the way the data source view exposes them', () => {
        const renamed: DataSource = {
            ...ordersDataSource,
            fields: ordersDataSource.fields.map((field) =>
                field.id === 'region' ? { ...field, id: 'f_region' } : field,
            ),
        };
        const result = compileOk(sheetWith({ rows: [{ id: 'p1', field: 'f_region' }] }), renamed);
        expect(result.plan.columns[0].sql).toBe('"f_region"');
    });

    it('reads another relation when asked, quoted', () => {
        const result = compileOk(
            sheetWith({ rows: [{ id: 'p1', field: 'region' }] }),
            ordersDataSource,
            { source: 'my "view"' },
        );
        expect(result.sql).toContain('FROM "my ""view"""');
    });

    it('checks the sheet belongs to the data source', () => {
        const result = compile({ ...sheetWith({}), dataSourceId: 'other' }, ordersDataSource);
        expect(result).toEqual({
            ok: false,
            diagnostics: [
                {
                    severity: 'error',
                    message: 'Sheet uses data source "other"',
                    path: ['dataSourceId'],
                },
            ],
        });
    });
});

describe('compile: dates', () => {
    function dateColumn(date: NonNullable<Sheet['rows'][0]['date']>, weekStart = 'sunday') {
        const dataSource: DataSource = {
            ...ordersDataSource,
            weekStart: weekStart as DataSource['weekStart'],
        };
        const result = compileOk(
            sheetWith({ columns: [{ id: 'p1', field: 'order_date', date }] }),
            dataSource,
        );
        return result.plan.columns[0];
    }

    it('compiles date parts to integers and truncations to dates', () => {
        expect(dateColumn({ mode: 'part', part: 'quarter' })).toMatchObject({
            sql: 'quarter("order_date")',
            dataType: 'integer',
            caption: 'QUARTER(Order Date)',
        });
        expect(dateColumn({ mode: 'trunc', level: 'year' })).toMatchObject({
            sql: 'CAST(date_trunc(\'year\', "order_date") AS DATE)',
            dataType: 'date',
            caption: 'YEAR(Order Date)',
        });
        expect(dateColumn({ mode: 'exact' })).toMatchObject({
            sql: '"order_date"',
            caption: 'Order Date',
        });
    });

    it("uses the data source's first day of the week", () => {
        expect(dateColumn({ mode: 'part', part: 'weekday' }, 'monday').sql).toBe(
            '((isodow("order_date") - 1) + 1)',
        );
        expect(dateColumn({ mode: 'trunc', level: 'week' }, 'monday').sql).toBe(
            'CAST(date_trunc(\'week\', "order_date") AS DATE)',
        );
    });

    it('draws a continuous date against a measure as a line', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'day' } }],
                rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            }),
            ordersDataSource,
        );
        expect(result.paneLayout.layers[0].markType).toBe('line');
    });
});

describe('compile: aggregations', () => {
    it('refuses an aggregation that does not fit the data type', () => {
        expect(
            diagnosticsOf({
                rows: [{ id: 'p1', field: 'region', role: 'measure', aggregation: 'sum' }],
            }),
        ).toEqual(['error rows.0: Can\'t use sum on "Region"']);
    });

    it("refuses 'agg' on a plain column (it's for aggregate calcs, #22)", () => {
        expect(diagnosticsOf({ rows: [{ id: 'p1', field: 'sales', aggregation: 'agg' }] })).toEqual(
            ['error rows.0: "Sales" can only be aggregated by its own calc'],
        );
    });

    it('gives one mark per row when measures are disaggregated', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'sales', aggregation: 'sum' }],
                rows: [{ id: 'p2', field: 'profit', aggregation: 'sum' }],
                layers: [card({ tooltip: [{ id: 'p3', field: 'region' }] })],
                options: {
                    showEmptyRows: false,
                    showEmptyColumns: false,
                    stack: 'auto',
                    aggregateMeasures: false,
                },
            }),
            ordersDataSource,
        );
        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "region" AS "d0", "sales" AS "m0", "profit" AS "m1" FROM "dsv_orders"',
                '"d0" ASC NULLS LAST',
            ),
        );
        expect(result.paneLayout.columns.axes[0].pills[0].caption).toBe('Sales');
    });

    it('shows a dimension on Tooltip as ATTR, without splitting marks', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'category' }],
                rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
                layers: [card({ tooltip: [{ id: 'p3', field: 'region' }] })],
            }),
            ordersDataSource,
        );
        expect(result.plan.lod).toEqual(['d0']);
        expect(result.plan.columns[2]).toMatchObject({
            name: 'm1',
            aggregation: 'attr',
            sql: 'CASE WHEN MIN("region") IS NOT DISTINCT FROM MAX("region") THEN MIN("region") END',
        });
    });
});

describe('compile: Marks card', () => {
    it('only takes discrete pills on Shape', () => {
        expect(
            diagnosticsOf({
                layers: [card({ shape: { id: 'p1', field: 'sales', aggregation: 'sum' } })],
            }),
        ).toEqual(['error layers.0.encodings.shape: Shape only takes discrete fields']);
    });

    it('refuses Marks cards that split marks differently (one query per LOD comes later)', () => {
        expect(
            diagnosticsOf({
                columns: [
                    { id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } },
                ],
                rows: [
                    { id: 'p2', field: 'sales', aggregation: 'sum' },
                    {
                        id: 'p3',
                        field: 'profit',
                        aggregation: 'sum',
                        dualAxis: { synchronized: false },
                    },
                ],
                layers: [
                    card({}),
                    { ...card({ color: { id: 'p4', field: 'region' } }, 'l2'), pillId: 'p3' },
                ],
            }),
        ).toEqual(['error layers: Marks cards with different detail are not supported yet']);
    });

    it('leaves out a card whose measure is not on the view', () => {
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'sales', aggregation: 'sum' }],
                layers: [card({}), { ...card({}, 'l2'), pillId: 'gone' }],
            }),
            ordersDataSource,
        );
        expect(result.paneLayout.layers.map((layer) => layer.id)).toEqual(['l1']);
    });

    it('stacks only bars and areas on automatic, and follows the option otherwise', () => {
        const parts = {
            columns: [{ id: 'p1', field: 'category' }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' as const }],
        };
        const stacked = (
            stack: Sheet['options']['stack'],
            markType: Sheet['layers'][0]['markType'],
        ) =>
            compileOk(
                sheetWith({
                    ...parts,
                    layers: [{ ...card({}), markType }],
                    options: {
                        showEmptyRows: false,
                        showEmptyColumns: false,
                        stack,
                        aggregateMeasures: true,
                    },
                }),
                ordersDataSource,
            ).paneLayout.layers[0].stacked;

        expect(stacked('auto', 'bar')).toBe(true);
        expect(stacked('auto', 'area')).toBe(true);
        expect(stacked('auto', 'line')).toBe(false);
        expect(stacked('on', 'circle')).toBe(true);
        expect(stacked('off', 'bar')).toBe(false);
    });
});

describe('compile: Measure Names / Measure Values', () => {
    it('draws Measure Values on an axis with Measure Names on Color', () => {
        const result = compileOk(
            sheetWith({
                columns: [{ id: 'p1', field: 'region' }],
                rows: [{ id: 'p2', field: MEASURE_VALUES }],
                measureValues: [
                    { id: 'p4', field: 'sales', aggregation: 'sum' },
                    { id: 'p5', field: 'profit', aggregation: 'sum' },
                ],
                layers: [card({ color: { id: 'p3', field: MEASURE_NAMES } })],
            }),
            ordersDataSource,
        );
        expect(result.paneLayout.rows.axes[0].pills[0]).toMatchObject({
            column: '$measure_values',
            caption: 'Measure Values',
        });
        expect(result.paneLayout.layers[0].encodings.color?.column).toBe('$measure_names');

        // Sales and profit marks in each region pane; the axis covers both (stacked bars)
        const grid = assemble(
            result,
            table(
                ['d0', 'm0', 'm1'],
                [
                    ['East', 100, -10],
                    ['West', 50, 20],
                ],
            ),
        );
        expect(grid.panes.map((pane) => pane.marks.length)).toEqual([2, 2]);
        expect(grid.axes[0].domain).toEqual([-10, 100]);
    });

    it('needs measures behind Measure Values', () => {
        expect(
            diagnosticsOf({ layers: [card({ label: [{ id: 'p1', field: MEASURE_VALUES }] })] }),
        ).toEqual(['error measureValues: Measure Values has no measures']);

        expect(
            diagnosticsOf({
                measureValues: [{ id: 'p2', field: 'region' }],
                layers: [card({ label: [{ id: 'p1', field: MEASURE_VALUES }] })],
            }),
        ).toEqual(['error measureValues.0: Measure Values only holds measures']);
    });
});

describe('compile: fields later issues compile', () => {
    const base: Omit<Field, 'source'> = {
        id: 'x',
        name: 'X',
        dataType: 'float',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'sum',
    };

    it('compiles groups to CASE and fixed sets to In / Out (#25)', () => {
        const dataSource = withFields(
            {
                ...base,
                id: 'group',
                name: 'Group',
                dataType: 'string',
                source: 'group',
                of: 'region',
                groups: [{ label: 'Coast', members: ['West', 'East'] }],
                includeOther: false,
            },
            {
                ...base,
                id: 'set',
                name: 'Set',
                dataType: 'boolean',
                source: 'set',
                of: 'region',
                definition: { kind: 'fixed', members: ['West'] },
            },
        );
        const result = compileOk(
            sheetWith({
                rows: [
                    { id: 'p1', field: 'group' },
                    { id: 'p2', field: 'set' },
                ],
            }),
            dataSource,
        );
        expect(result.plan.columns.map((column) => column.sql)).toEqual([
            `CASE WHEN "region" IN ('West', 'East') THEN 'Coast' ELSE "region" END`,
            `CASE WHEN COALESCE("region" IN ('West'), FALSE) THEN 'In' ELSE 'Out' END`,
        ]);
    });

    it('compiles a bin of a bin, and reports a bin sized by a missing parameter (#25)', () => {
        const dataSource = withFields(
            { ...base, id: 'b1', name: 'B1', source: 'bin', of: 'sales', size: 100 },
            { ...base, id: 'b2', name: 'B2', source: 'bin', of: 'b1', size: 1000 },
            { ...base, id: 'b3', name: 'B3', source: 'bin', of: 'sales', size: { parameter: 'n' } },
            { ...base, id: 'loop', name: 'Loop', source: 'bin', of: 'loop', size: 1 },
        );
        const result = compileOk(sheetWith({ rows: [{ id: 'p1', field: 'b2' }] }), dataSource);
        expect(result.plan.columns[0].sql).toBe('FLOOR(FLOOR("sales" / 100) * 100 / 1000) * 1000');

        expect(
            diagnosticsOf(
                {
                    rows: [
                        { id: 'p1', field: 'b3' },
                        { id: 'p2', field: 'loop' },
                    ],
                },
                dataSource,
            ),
        ).toEqual([
            'error rows.0: Bin "B3": Parameter "n" doesn\'t exist',
            'error rows.1: Bin "Loop" points at a missing field',
        ]);
    });
});

describe('compile: stages owned by later issues', () => {
    it('places data source filters in dsf and context filters in ctx (#21)', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            dataSourceFilters: [
                {
                    id: 'ds1',
                    field: 'region',
                    condition: { kind: 'list', values: ['West'], exclude: false },
                },
            ],
        };
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'region' }],
                filters: [
                    {
                        id: 'f1',
                        field: 'segment',
                        stage: 'context',
                        condition: { kind: 'list', values: ['Consumer'], exclude: false },
                    },
                ],
            }),
            dataSource,
        );
        expect(normalizeSql(result.sql)).toBe(
            normalizeSql(
                'WITH dsf AS (SELECT * FROM "dsv_orders" WHERE ("region" IN (\'West\'))), ' +
                    'ctx AS (SELECT * FROM dsf WHERE ("segment" IN (\'Consumer\'))), ' +
                    'marks AS (SELECT "region" AS "d0" FROM ctx GROUP BY ALL) ' +
                    'SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST',
            ),
        );
    });

    it('reads table calcs (#23) from their own columns, filled in after the query', () => {
        const runningSum = {
            quick: { type: 'runningTotal' as const, aggregation: 'sum' as const },
            compute: { using: 'tableAcross' as const },
        };
        const result = compileOk(
            sheetWith({
                rows: [{ id: 'p1', field: 'sales', aggregation: 'sum', tableCalc: runningSum }],
                layers: [card({ label: [{ id: 'p2', field: 'sales', aggregation: 'sum' }] })],
            }),
            ordersDataSource,
        );
        // Both pills share SUM(Sales) in the query; the table calc has a column of its own
        expect(result.plan.columns.map((column) => column.name)).toEqual(['m0']);
        expect(result.paneLayout.rows.axes[0].pills[0]).toMatchObject({
            column: '$tc_p1',
            caption: 'Running Sum of SUM(Sales)',
        });
        expect(result.paneLayout.layers[0].encodings.label[0].column).toBe('m0');
        expect(result.plan.post).toEqual([
            {
                kind: 'tableCalc',
                calc: {
                    column: '$tc_p1',
                    expr: { op: 'call', fn: 'RUNNING_SUM', args: [{ op: 'column', column: 'm0' }] },
                    partitionBy: [],
                    orderBy: [],
                },
            },
        ]);
    });

    it('plans no totals where there is nothing to total over', () => {
        const result = compile(
            sheetWith({
                rows: [
                    {
                        id: 'p1',
                        field: 'region',
                        subtotals: true,
                        sort: {
                            by: 'field',
                            field: 'sales',
                            aggregation: 'sum',
                            direction: 'desc',
                        },
                    },
                ],
                columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
                totals: {
                    rowGrandTotals: true,
                    columnGrandTotals: false,
                    rowGrandTotalsAt: 'right',
                    columnGrandTotalsAt: 'bottom',
                    using: 'automatic',
                },
            }),
            ordersDataSource,
        );
        // Row grand totals need column headers, and a subtotal on the innermost level would
        // repeat every mark (#29)
        expect(result.ok).toBe(true);
        expect(result.diagnostics).toEqual([]);
        if (result.ok) expect(result.plan.post.some((step) => step.kind === 'totals')).toBe(false);
    });

    it('sorts headers alphabetically descending, nulls still last', () => {
        const result = compileOk(
            sheetWith({
                rows: [
                    { id: 'p1', field: 'segment', sort: { by: 'alphabetic', direction: 'desc' } },
                ],
            }),
            ordersDataSource,
        );
        expect(result.sql).toContain('ORDER BY "d0" DESC NULLS LAST');
        expect(result.paneLayout.rows.headers[0].direction).toBe('desc');

        const grid = assemble(result, table(['d0'], [['Consumer'], [null], ['Corporate']]));
        expect(grid.rows.map((line) => line.tuple)).toEqual([['Corporate'], ['Consumer'], [null]]);
    });
});
