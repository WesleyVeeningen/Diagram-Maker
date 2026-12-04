// @vitest-environment node
// Parameters, bins, groups, sets and drilling end to end: build the spec with the same helpers
// the data pane uses, compile it, run the SQL in DuckDB on fixtures/orders.csv and check the
// marks against numbers worked out by hand (the DuckDB CLI on the CSV, see each test).
import { assemble, compile, type Row } from '../../compiler/index.ts';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import {
    addCalculatedField,
    addFilter,
    addField,
    addFieldToShelf,
    addParameter,
    addSheet,
    createWorkbook,
    addDataSource,
    drillDown,
    drillUp,
    examples,
    ordersDataSource,
    setParameterValue,
    type Field,
    type NewParameter,
    type SetDefinition,
    type Sheet,
    type Workbook,
} from '../../spec/index.ts';
import { readFileSync } from 'node:fs';
import { analyticsConstant, binOf, dropOnField, drill, drillControl } from './index.ts';
import { newBinField, newGroupField, newSetField } from './fields.ts';

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders');
});
afterAll(() => db?.close());

function field(id: string): Field {
    return ordersDataSource.fields.find((f) => f.id === id)!;
}

function baseWorkbook(): Workbook {
    return addSheet(addDataSource(createWorkbook(), ordersDataSource), {
        dataSourceId: 'orders',
        id: 's1',
        name: 'Sheet 1',
    });
}

function sheetOf(workbook: Workbook): Sheet {
    return workbook.sheets[0];
}

// Compile the first sheet with the workbook's parameters, run it, and give the marks
function marks(workbook: Workbook) {
    const sheet = sheetOf(workbook);
    const dataSource = workbook.dataSources[0];
    const compiled = compile(sheet, dataSource, { parameters: workbook.parameters });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics, null, 2));
    const rows = db.run(compiled.sql!);
    return { compiled, rows, grid: assemble(compiled, rows) };
}

// d0 → m0 of every mark, money rounded to cents
function byFirstDimension(workbook: Workbook): Record<string, number> {
    const { rows } = marks(workbook);
    return Object.fromEntries(
        rows.map((row) => [String(row.d0), Math.round(Number(row.m0) * 100) / 100]),
    );
}

function put(
    workbook: Workbook,
    fieldId: string,
    shelf: 'rows' | 'columns',
    aggregation?: 'count',
) {
    return addFieldToShelf(workbook, 's1', fieldId, { shelf }, aggregation ? { aggregation } : {});
}

const sum = (rows: Row[], column: string) =>
    Math.round(rows.reduce((total, row) => total + Number(row[column] ?? 0), 0) * 100) / 100;

describe('bins', () => {
    // duckdb: select floor(sales/100)*100, count(sales) from 'orders.csv' group by 1
    const byHundred = {
        0: 23,
        100: 8,
        200: 4,
        300: 3,
        500: 2,
        700: 1,
        800: 4,
        1000: 1,
        1100: 1,
        1200: 2,
        1700: 1,
    };

    it('vizql.md Ex 12: the histogram example compiles and counts each bucket of 100', () => {
        const example = examples.find((e) => e.id === 'ex12')!;
        expect(byFirstDimension(example.workbook)).toEqual(
            Object.fromEntries(Object.entries(byHundred).map(([k, v]) => [String(k), v])),
        );
    });

    it('a bin made in the data pane gives the same histogram, and matches binOf in JS', () => {
        let workbook = addField(
            baseWorkbook(),
            'orders',
            newBinField(field('sales'), 100, 'Sales (bin)'),
        );
        const binId = workbook.dataSources[0].fields.at(-1)!.id;
        workbook = put(put(workbook, binId, 'columns'), 'sales', 'rows', 'count');

        const expected = new Map<number, number>();
        for (const row of orders) {
            const bin = binOf(Number(row.sales), 100)!;
            expected.set(bin, (expected.get(bin) ?? 0) + 1);
        }
        const { rows } = marks(workbook);
        expect(rows.map((row) => [row.d0, row.m0])).toEqual(
            [...expected].sort((a, b) => a[0] - b[0]),
        );
        expect(Object.fromEntries(rows.map((row) => [row.d0, row.m0]))).toEqual(byHundred);
    });

    it('takes its size from a parameter, and a new value is a new query', () => {
        let workbook = addParameter(baseWorkbook(), {
            id: 'bin_size',
            name: 'Bin size',
            dataType: 'integer',
            value: 500,
            allowed: { kind: 'range', min: 100, max: 1000, step: 100 },
        });
        workbook = addField(
            workbook,
            'orders',
            newBinField(field('sales'), { parameter: 'bin_size' }, 'Sales (bin)'),
        );
        const binId = workbook.dataSources[0].fields.at(-1)!.id;
        workbook = put(put(workbook, binId, 'columns'), 'sales', 'rows', 'count');

        // duckdb: select floor(sales/500)*500, count(*) from 'orders.csv' group by 1
        expect(byFirstDimension(workbook)).toEqual({ 0: 38, 500: 7, 1000: 4, 1500: 1 });
        expect(byFirstDimension(setParameterValue(workbook, 'bin_size', 1000))).toEqual({
            0: 45,
            1000: 5,
        });
    });
});

describe('groups', () => {
    // duckdb: select region, sum(sales) from 'orders.csv' group by 1
    // East 4073, North 2832.8, South 2651.6, West 6440.35
    function grouped(includeOther: boolean) {
        let workbook = addField(
            baseWorkbook(),
            'orders',
            newGroupField(
                field('region'),
                [{ label: 'North & East', members: ['North', 'East'] }],
                includeOther,
                'Region (group)',
            ),
        );
        const id = workbook.dataSources[0].fields.at(-1)!.id;
        workbook = put(put(workbook, id, 'rows'), 'sales', 'columns');
        return byFirstDimension(workbook);
    }

    it('maps members to a label and keeps the rest as they are', () => {
        expect(grouped(false)).toEqual({ 'North & East': 6905.8, South: 2651.6, West: 6440.35 });
    });

    it('puts the rest in Other when Include Other is on', () => {
        expect(grouped(true)).toEqual({ 'North & East': 6905.8, Other: 9091.95 });
    });

    it('groups a null member like any other (city, ORD-1043)', () => {
        let workbook = addField(
            baseWorkbook(),
            'orders',
            newGroupField(
                field('city'),
                [{ label: 'Unknown', members: [null] }],
                true,
                'City (group)',
            ),
        );
        const id = workbook.dataSources[0].fields.at(-1)!.id;
        workbook = put(put(workbook, id, 'rows'), 'sales', 'columns', 'count');
        const nullCity = orders.filter((row) => row.city === null).length;
        expect(byFirstDimension(workbook)).toEqual({ Unknown: nullCity, Other: 50 - nullCity });
    });
});

describe('sets', () => {
    function withSet(definition: SetDefinition, of = 'region', workbook = baseWorkbook()) {
        const next = addField(workbook, 'orders', newSetField(field(of), definition, 'My set'));
        return { workbook: next, id: next.dataSources[0].fields.at(-1)!.id };
    }

    // In / Out on Rows, SUM(Sales) on Columns
    function inOut(workbook: Workbook, id: string) {
        return byFirstDimension(put(put(workbook, id, 'rows'), 'sales', 'columns'));
    }

    it('a fixed set is In / Out', () => {
        const { workbook, id } = withSet({ kind: 'fixed', members: ['West', 'East'] });
        expect(inOut(workbook, id)).toEqual({ In: 10513.35, Out: 5484.4 });
    });

    it('a conditional set keeps the members whose aggregate passes', () => {
        // East 4073 and West 6440.35 are above 3000
        const { workbook, id } = withSet({
            kind: 'condition',
            condition: { kind: 'compare', by: 'sales', aggregation: 'sum', op: '>', value: 3000 },
        });
        expect(inOut(workbook, id)).toEqual({ In: 10513.35, Out: 5484.4 });
        const { compiled } = marks(put(put(workbook, id, 'rows'), 'sales', 'columns'));
        expect(compiled.sql).toContain(`"$set_${id}" AS (`);
    });

    it('a formula condition works too', () => {
        const { workbook, id } = withSet({
            kind: 'condition',
            condition: { kind: 'formula', formula: 'SUM([Sales]) < 2700' },
        });
        expect(inOut(workbook, id)).toEqual({ In: 2651.6, Out: 13346.15 });
    });

    it('a parameter-driven Top N set follows the parameter', () => {
        const topN: NewParameter = {
            id: 'top_n',
            name: 'Top N',
            dataType: 'integer',
            value: 3,
            allowed: { kind: 'range', min: 1, max: 12, step: 1 },
        };
        const { workbook, id } = withSet(
            {
                kind: 'topN',
                direction: 'top',
                n: { parameter: 'top_n' },
                by: 'sales',
                aggregation: 'sum',
            },
            'customer_name',
            addParameter(baseWorkbook(), topN),
        );
        // Customers on Rows with the set on Columns: which customers are In
        const view = put(
            put(put(workbook, 'customer_name', 'rows'), id, 'columns'),
            'sales',
            'columns',
        );
        const inCustomers = (wb: Workbook) => {
            const { rows, compiled } = marks(wb);
            const column = (fieldId: string) =>
                compiled.plan.columns.find((c) => c.field === fieldId && c.role === 'dimension')!
                    .name;
            return rows
                .filter((row) => row[column(id)] === 'In')
                .map((row) => row[column('customer_name')])
                .sort();
        };

        // duckdb: select customer_name, sum(sales) from 'orders.csv' group by 1 order by 2 desc
        expect(inCustomers(view)).toEqual(['Hiro Tanaka', 'Jonas Müller', 'Mateo Alvarez']);
        expect(inCustomers(setParameterValue(view, 'top_n', 1))).toEqual(['Jonas Müller']);
        expect(inCustomers(setParameterValue(view, 'top_n', 5))).toHaveLength(5);

        // Bottom 2: Gustavo Peña 274, Eva Lindqvist 363.3
        const bottom = withSet(
            { kind: 'topN', direction: 'bottom', n: 2, by: 'sales', aggregation: 'sum' },
            'customer_name',
        );
        expect(inOut(bottom.workbook, bottom.id).In).toBe(637.3);
    });

    // Sets and Top N on the Filters shelf (#21 places them, #25 computes the set)
    describe('as filters', () => {
        const topN: NewParameter = {
            id: 'top_n',
            name: 'Top N',
            dataType: 'integer',
            value: 3,
            allowed: { kind: 'range', min: 1, max: 12, step: 1 },
        };
        const keepIn = { kind: 'list', values: [true], exclude: false } as const;
        const customers = (workbook: Workbook) =>
            marks(workbook)
                .rows.map((row) => String(row.d0))
                .sort();

        it('a fixed set keeps its members', () => {
            const { workbook, id } = withSet({ kind: 'fixed', members: ['West', 'East'] });
            const view = addFilter(put(put(workbook, 'region', 'rows'), 'sales', 'columns'), 's1', {
                field: id,
                stage: 'dimension',
                condition: keepIn,
            });
            expect(byFirstDimension(view)).toEqual({ East: 4073, West: 6440.35 });
        });

        it('a Top N set by a parameter keeps the top customers', () => {
            const { workbook, id } = withSet(
                {
                    kind: 'topN',
                    direction: 'top',
                    n: { parameter: 'top_n' },
                    by: 'sales',
                    aggregation: 'sum',
                },
                'customer_name',
                addParameter(baseWorkbook(), topN),
            );
            const view = addFilter(
                put(put(workbook, 'customer_name', 'rows'), 'sales', 'columns'),
                's1',
                { field: id, stage: 'dimension', condition: keepIn },
            );
            expect(customers(view)).toEqual(['Hiro Tanaka', 'Jonas Müller', 'Mateo Alvarez']);
            expect(customers(setParameterValue(view, 'top_n', 1))).toEqual(['Jonas Müller']);
        });

        it('a Top N filter follows its parameter', () => {
            const view = addFilter(
                put(
                    put(addParameter(baseWorkbook(), topN), 'customer_name', 'rows'),
                    'sales',
                    'columns',
                ),
                's1',
                {
                    field: 'customer_name',
                    stage: 'dimension',
                    condition: {
                        kind: 'topN',
                        direction: 'top',
                        n: { parameter: 'top_n' },
                        by: 'sales',
                        aggregation: 'sum',
                    },
                },
            );
            expect(customers(view)).toEqual(['Hiro Tanaka', 'Jonas Müller', 'Mateo Alvarez']);
            // duckdb: Jonas Müller 3145.7, Mateo Alvarez 2245.9, Hiro Tanaka 1880.3
            expect(customers(setParameterValue(view, 'top_n', 2))).toEqual([
                'Jonas Müller',
                'Mateo Alvarez',
            ]);
        });
    });

    it('combines two sets on the same field', () => {
        let workbook = baseWorkbook();
        const a = withSet({ kind: 'fixed', members: ['West', 'East'] }, 'region', workbook);
        workbook = addField(
            a.workbook,
            'orders',
            newSetField(
                field('region'),
                {
                    kind: 'condition',
                    condition: {
                        kind: 'compare',
                        by: 'sales',
                        aggregation: 'sum',
                        op: '<',
                        value: 5000,
                    },
                },
                'Small regions',
            ),
        );
        const b = workbook.dataSources[0].fields.at(-1)!.id;
        const combined = (op: 'union' | 'intersect' | 'leftExcept' | 'rightExcept') => {
            const next = addField(
                workbook,
                'orders',
                newSetField(
                    field('region'),
                    { kind: 'combined', left: a.id, right: b, op },
                    `C ${op}`,
                ),
            );
            const id = next.dataSources[0].fields.at(-1)!.id;
            return inOut(next, id).In;
        };
        // A = {East, West}, B = {East, North, South}
        expect(combined('union')).toBe(15997.75);
        expect(combined('intersect')).toBe(4073);
        expect(combined('leftExcept')).toBe(6440.35);
        expect(combined('rightExcept')).toBe(5484.4);
    });

    it('is a boolean in a calc: IF [Top customers] THEN name ELSE "Other"', () => {
        const top = withSet(
            { kind: 'topN', direction: 'top', n: 2, by: 'sales', aggregation: 'sum' },
            'customer_name',
        );
        const named = top.workbook.dataSources[0].fields.at(-1)!;
        const workbook = addCalculatedField(top.workbook, 'orders', {
            id: 'who',
            name: 'Who',
            formula: `IF [${named.name}] THEN [Customer Name] ELSE "Other" END`,
            dataType: 'string',
            role: 'dimension',
        });
        const result = byFirstDimension(put(put(workbook, 'who', 'rows'), 'sales', 'columns'));
        expect(result).toEqual({
            'Jonas Müller': 3145.7,
            'Mateo Alvarez': 2245.9,
            Other: Math.round((sum(orders, 'sales') - 3145.7 - 2245.9) * 100) / 100,
        });
    });
});

describe('parameters', () => {
    it('swap a dimension with a list parameter (calculations.md §5)', () => {
        let workbook = addParameter(baseWorkbook(), {
            id: 'by',
            name: 'Break down by',
            dataType: 'string',
            value: 'Region',
            allowed: { kind: 'list', values: [{ value: 'Region' }, { value: 'Category' }] },
        });
        workbook = addCalculatedField(workbook, 'orders', {
            id: 'breakdown',
            name: 'Breakdown',
            formula:
                'CASE [Parameters].[Break down by] WHEN "Region" THEN [Region] WHEN "Category" THEN [Category] END',
            dataType: 'string',
            role: 'dimension',
        });
        workbook = put(put(workbook, 'breakdown', 'rows'), 'sales', 'columns');
        expect(Object.keys(byFirstDimension(workbook))).toEqual(['East', 'North', 'South', 'West']);
        expect(
            Object.keys(byFirstDimension(setParameterValue(workbook, 'by', 'Category'))),
        ).toEqual(['Furniture', 'Office Supplies', 'Technology']);
    });

    it('gives a reference line its value', () => {
        const parameters = [
            {
                id: 'target',
                name: 'Target',
                dataType: 'float' as const,
                value: 2500,
                allowed: { kind: 'all' as const },
            },
        ];
        expect(analyticsConstant({ source: 'parameter', parameter: 'target' }, parameters)).toEqual(
            { ok: true, value: 2500 },
        );
    });
});

describe('drill down and up', () => {
    it('a date hierarchy: YEAR → QUARTER → MONTH and back', () => {
        let workbook = put(put(baseWorkbook(), 'order_date', 'columns'), 'sales', 'rows');
        const year = sheetOf(workbook).columns[0].id;
        expect(drillControl(workbook, 's1', year)).toBe('down');
        // duckdb: select count(distinct year(order_date)) ... → 2 years
        expect(marks(workbook).rows).toHaveLength(2);

        workbook = drill(workbook, 's1', year);
        const quarter = sheetOf(workbook).columns[1];
        expect(quarter.date).toEqual({ mode: 'part', part: 'quarter' });
        expect(drillControl(workbook, 's1', year)).toBe('up');
        const quarters = new Set(
            orders.map((row) => {
                const date = String(row.order_date);
                return `${date.slice(0, 4)}-${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
            }),
        );
        expect(marks(workbook).rows).toHaveLength(quarters.size);

        workbook = drillDown(workbook, 's1', quarter.id);
        expect(sheetOf(workbook).columns.map((pill) => pill.date)).toEqual([
            { mode: 'part', part: 'year' },
            { mode: 'part', part: 'quarter' },
            { mode: 'part', part: 'month' },
        ]);
        const months = new Set(orders.map((row) => String(row.order_date).slice(0, 7)));
        expect(marks(workbook).rows).toHaveLength(months.size);

        // Up from the top removes both deeper levels
        workbook = drill(workbook, 's1', year);
        expect(sheetOf(workbook).columns).toHaveLength(1);
        expect(marks(workbook).rows).toHaveLength(2);
    });

    it('a geo hierarchy made by dropping fields on each other: Region → State → City', () => {
        let workbook = dropOnField(baseWorkbook(), 'orders', 'state', 'region', 'Geography');
        workbook = dropOnField(workbook, 'orders', 'city', 'state');
        expect(workbook.dataSources[0].hierarchies).toEqual([
            { id: 'h1', name: 'Geography', levels: ['region', 'state', 'city'] },
        ]);

        workbook = put(put(workbook, 'region', 'rows'), 'sales', 'columns');
        const region = sheetOf(workbook).rows[0].id;
        expect(Object.keys(byFirstDimension(workbook))).toHaveLength(4);

        workbook = drill(workbook, 's1', region);
        const state = sheetOf(workbook).rows[1];
        expect(state.field).toBe('state');
        const states = new Set(orders.map((row) => `${row.region}|${row.state}`));
        expect(marks(workbook).rows).toHaveLength(states.size);

        workbook = drill(workbook, 's1', state.id);
        const cities = new Set(orders.map((row) => `${row.region}|${row.state}|${row.city}`));
        expect(marks(workbook).rows).toHaveLength(cities.size);
        expect(drillControl(workbook, 's1', sheetOf(workbook).rows[2].id)).toBeUndefined();

        workbook = drillUp(workbook, 's1', state.id);
        expect(sheetOf(workbook).rows.map((pill) => pill.field)).toEqual(['region', 'state']);
        workbook = drill(workbook, 's1', region);
        expect(sheetOf(workbook).rows.map((pill) => pill.field)).toEqual(['region']);
        // The marks are back to the region totals
        const totals = byFirstDimension(workbook);
        expect(totals).toEqual({ East: 4073, North: 2832.8, South: 2651.6, West: 6440.35 });
    });
});

// The expected answers file still agrees with what we hand-computed above
it('fixtures/expected/sales-by-region.json matches the group test inputs', () => {
    const file = new URL('../../../fixtures/expected/sales-by-region.json', import.meta.url);
    const expected = JSON.parse(readFileSync(file, 'utf8')) as {
        result: { region: string; sum_sales: number }[];
    };
    expect(expected.result.map((row) => [row.region, row.sum_sales])).toEqual([
        ['East', 4073],
        ['North', 2832.8],
        ['South', 2651.6],
        ['West', 6440.35],
    ]);
});
