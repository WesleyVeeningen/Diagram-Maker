// The compile side: which columns table calc pills read, the SQL they add, and the errors
// a sheet gets when a table calc can't be planned.
import { compile } from '../../compiler/compile.ts';
import { compileOk, normalizeSql } from '../../compiler/testing.ts';
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import {
    MEASURE_NAMES,
    MEASURE_VALUES,
    type CalcField,
    type DataSource,
    type Pill,
    type Sheet,
    type TableCalc,
} from '../../spec/index.ts';

const region: Pill = { id: 'region', field: 'region' };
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

const withCalcs = (...calcs: CalcField[]): DataSource => ({
    ...ordersDataSource,
    fields: [...ordersDataSource.fields, ...calcs],
});

const sheet = (parts: Partial<Sheet>) => ordersSheet('sheet1', 'Sheet 1', parts);
const textLayer = (pills: Pill[]): Sheet['layers'] => [
    { id: 'l1', markType: 'text', encodings: { label: pills, detail: [], tooltip: [] } },
];

function errorsOf(parts: Partial<Sheet>, dataSource: DataSource = ordersDataSource) {
    const result = compile(sheet(parts), dataSource);
    return result.diagnostics.map((d) => `${d.path.join('.')}: ${d.message}`);
}

const percentOfTotal: TableCalc = {
    quick: { type: 'percentOfTotal' },
    compute: { using: 'tableAcross' },
};

describe('planning table calcs', () => {
    it('joins TOTAL() in by partition, from the rows of the surviving marks', () => {
        const result = compileOk(
            sheet({
                rows: [region],
                columns: [year],
                layers: textLayer([
                    { id: 'p1', field: 'sales', aggregation: 'avg', tableCalc: percentOfTotal },
                ]),
            }),
            ordersDataSource,
        );
        const sql = normalizeSql(result.sql);
        expect(sql).toContain(
            'tc_rows AS (SELECT * FROM (SELECT *, year("order_date") AS "$k_d0", "region" AS "$k_d1" FROM "dsv_orders") AS r WHERE EXISTS (SELECT 1 FROM marks AS m WHERE m."d0" IS NOT DISTINCT FROM r."$k_d0" AND m."d1" IS NOT DISTINCT FROM r."$k_d1"))',
        );
        expect(sql).toContain(
            'tc_total_0 AS (SELECT "$k_d1", AVG("sales") AS "v" FROM tc_rows GROUP BY ALL)',
        );
        expect(sql).toContain(
            'SELECT marks.*, tc_total_0."v" AS "$tct0" FROM marks LEFT JOIN tc_total_0 ON marks."d1" IS NOT DISTINCT FROM tc_total_0."$k_d1" ORDER BY',
        );
        expect(result.plan.post[0]).toMatchObject({
            kind: 'tableCalc',
            calc: {
                column: '$tc_p1',
                expr: {
                    op: 'binary',
                    operator: '/',
                    left: { op: 'column', column: 'm0' },
                    right: { op: 'column', column: '$tct0' },
                },
                partitionBy: ['d1'],
            },
        });
    });

    it('adds the aggregate parts of a formula to the marks query, once each', () => {
        const calc = calcField(
            'f',
            'Share',
            'SUM([Sales]) / WINDOW_SUM(SUM([Sales])) + LOOKUP(SUM([Profit]), -1)',
        );
        const result = compileOk(
            sheet({
                rows: [region],
                layers: textLayer([{ id: 'p1', field: 'f', aggregation: 'agg' }]),
            }),
            withCalcs(calc),
        );
        const select = normalizeSql(result.sql).match(/marks AS \(SELECT (.*?) FROM/)?.[1];
        expect(select).toBe('"region" AS "d0", SUM("sales") AS "$tci0", SUM("profit") AS "$tci1"');
    });

    it('runs nested calcs first, and shares a nested calc used twice', () => {
        const running = calcField('running', 'Running', 'RUNNING_SUM(SUM([Sales]))');
        const outer = calcField('outer', 'Outer', '[Running] / LOOKUP([Running], -1)');
        const result = compileOk(
            sheet({
                rows: [region],
                layers: textLayer([{ id: 'p1', field: 'outer', aggregation: 'agg' }]),
            }),
            withCalcs(running, outer),
        );
        const columns = result.plan.post.map((step) =>
            step.kind === 'tableCalc' ? step.calc.column : step.kind,
        );
        expect(columns).toEqual(['$tcf0', '$tc_p1']);
    });

    it('runs before the Measure Values unpivot', () => {
        const result = compileOk(
            sheet({
                rows: [{ id: 'names', field: MEASURE_NAMES }],
                columns: [{ id: 'values', field: MEASURE_VALUES }],
                measureValues: [
                    { id: 'm1', field: 'sales', aggregation: 'sum' },
                    {
                        id: 'm2',
                        field: 'sales',
                        aggregation: 'sum',
                        tableCalc: { ...percentOfTotal, compute: { using: 'cell' } },
                    },
                ],
            }),
            ordersDataSource,
        );
        expect(result.plan.post.map((step) => step.kind)).toEqual([
            'tableCalc',
            'unpivotMeasureValues',
        ]);
        const unpivot = result.plan.post[1];
        expect(unpivot.kind === 'unpivotMeasureValues' && unpivot.measures[1].column).toBe(
            '$tc_m2',
        );
    });
});

describe('table calc errors', () => {
    it('Specific Dimensions must be in the view', () => {
        const tableCalc: TableCalc = {
            quick: { type: 'runningTotal', aggregation: 'sum' },
            compute: { using: 'specific', fields: [{ field: 'category' }] },
        };
        expect(
            errorsOf({
                rows: [region],
                layers: textLayer([{ id: 'p1', field: 'sales', aggregation: 'sum', tableCalc }]),
            }),
        ).toEqual([
            'layers.0.encodings.label.0.tableCalc.compute.fields.0: "category" is not a dimension in the view',
        ]);
    });

    it('only measures take a table calc', () => {
        expect(
            errorsOf({ rows: [{ id: 'p1', field: 'region', tableCalc: percentOfTotal }] }),
        ).toEqual(['rows.0.tableCalc: Table calculations only apply to measures']);
    });

    it('says which parts of a formula the marks can not run yet', () => {
        const cases: [string, string][] = [
            ["UPPER(STR(INDEX())) + '.'", ''],
            ["DATENAME('month', DATEADD('day', INDEX(), #2024-01-01#))", 'DATEADD'],
            ['RUNNING_SUM(PREVIOUS_VALUE(0) + SUM([Sales]))', 'PREVIOUS_VALUE'],
            ['SUM([Sales]) / TOTAL(RUNNING_SUM(SUM([Sales])))', 'TOTAL'],
        ];
        const messages = cases.map(([formula]) =>
            errorsOf(
                {
                    rows: [region],
                    layers: textLayer([{ id: 'p1', field: 'f', aggregation: 'agg' }]),
                },
                withCalcs(calcField('f', 'Calc', formula)),
            ),
        );
        expect(messages).toEqual([
            [],
            [
                'layers.0.encodings.label.0: "Calc": DATEADD can\'t be used on a table calculation yet',
            ],
            [
                'layers.0.encodings.label.0: "Calc": PREVIOUS_VALUE can\'t be used inside RUNNING_SUM yet',
            ],
            [
                'layers.0.encodings.label.0: "Calc": TOTAL of a table calculation isn\'t supported yet',
            ],
        ]);
    });

    it('a table calc formula needs aggregated measures', () => {
        const result = compile(
            {
                ...sheet({
                    rows: [region],
                    layers: textLayer([{ id: 'p1', field: 'f', aggregation: 'agg' }]),
                }),
                options: { ...sheet({}).options, aggregateMeasures: false },
            },
            withCalcs(calcField('f', 'Calc', 'RUNNING_SUM(SUM([Sales]))')),
        );
        expect(result.diagnostics.map((d) => d.message)).toEqual([
            '"Calc" is a table calculation, so measures must be aggregated',
        ]);
    });
});
