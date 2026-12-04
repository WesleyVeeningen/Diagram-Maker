// @vitest-environment node
// docs/recon/filters-analytics.md §2: the examples where the order of operations changes
// the answer. Each one compiles two sheets that differ only in where a filter runs, runs
// both in DuckDB on fixtures/orders.csv, and checks that the answers differ the way Tableau's
// do.
//
// Step 8 totals (#29) and step 10 (reference lines #29) aren't built yet. Where an example
// needs one, the test computes it the way that step will: from the marks the query hands to
// step 8, or from the marks still visible after step 9.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { DataSource, Filter, Pill, Sheet } from '../../spec/index.ts';
import { assemble, runPostSteps } from '../assemble.ts';
import { openOrders } from '../duckdbTesting.ts';
import { compileOk } from '../testing.ts';
import type { CompileOptions, Row } from '../types.ts';
import { extractFilterPredicates } from './place.ts';

let db: Awaited<ReturnType<typeof openOrders>>;

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});

afterAll(() => db?.close());

const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});
const sum = (id: string, field: string): Pill => ({ id, field, aggregation: 'sum' });

function run(parts: Partial<Sheet>, options: CompileOptions = {}, dataSource = ordersDataSource) {
    const compiled = compileOk(ordersSheet('sheet1', 'Order', parts), dataSource, options);
    const rows = db.run(compiled.sql ?? '');
    return { compiled, rows, grid: assemble(compiled, rows) };
}

const total = (rows: Row[], column: string) =>
    rows.reduce((sumSoFar, row) => sumSoFar + Number(row[column] ?? 0), 0);

const listFilter = (
    id: string,
    field: string,
    stage: Filter['stage'],
    values: string[],
    exclude = false,
): Filter => ({ id, field, stage, condition: { kind: 'list', values, exclude } });

describe('§2.1 Top N runs before a dimension filter', () => {
    const top3: Filter = {
        id: 'f1',
        field: 'customer_name',
        stage: 'dimension',
        condition: { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
    };
    const view = { rows: [dim('p1', 'customer_name')], columns: [sum('p2', 'sales')] };

    it('a Region filter after the Top 3 leaves only the East customers among the top 3', () => {
        const { rows, compiled } = run({
            ...view,
            filters: [top3, listFilter('f2', 'region', 'dimension', ['East'])],
        });
        // Jonas Müller, Mateo Alvarez (West) and Hiro Tanaka (East) are the top 3 overall
        expect(rows.map((row) => row.d0)).toEqual(['Hiro Tanaka']);
        // The Top N CTE reads the source, not dimf
        expect(compiled.sql).toContain(
            'filter_0 AS (\n    SELECT "customer_name" AS "$member"\n    FROM "dsv_orders"',
        );
    });

    it('with Region in context, the Top 3 is computed inside East', () => {
        const { rows, compiled } = run({
            ...view,
            filters: [top3, listFilter('f2', 'region', 'context', ['East'])],
        });
        expect(rows.map((row) => row.d0)).toEqual([
            'Dmitri Volkov',
            'Hiro Tanaka',
            'Ines Kowalczyk',
        ]);
        expect(compiled.sql).toContain('FROM ctx');
    });
});

describe('§2.2 step 4 ignores dimension filters unless they are in context', () => {
    // The recon uses {FIXED [Region] : SUM([Sales])}. FIXED LODs are #24; a condition filter
    // ("Region where SUM(Sales) >= 1000") runs at the same step 4 and shows the same rule.
    const regionsOver1000: Filter = {
        id: 'f1',
        field: 'region',
        stage: 'dimension',
        condition: { kind: 'compare', by: 'sales', aggregation: 'sum', op: '>=', value: 1000 },
    };
    const view = { rows: [dim('p1', 'region')], columns: [sum('p2', 'sales')] };

    it('the condition sees every category when Category is a dimension filter', () => {
        const { rows } = run({
            ...view,
            filters: [regionsOver1000, listFilter('f2', 'category', 'dimension', ['Furniture'])],
        });
        // Every region sells over 1000 in total, so all four stay, showing Furniture sales
        expect(rows.map((row) => row.d0)).toEqual(['East', 'North', 'South', 'West']);
        expect(rows.map((row) => row.m0)).toEqual([955.5, 441.5, 929.8, 1535.2]);
    });

    it('with Category in context, the condition only sees Furniture', () => {
        const { rows } = run({
            ...view,
            filters: [regionsOver1000, listFilter('f2', 'category', 'context', ['Furniture'])],
        });
        expect(rows.map((row) => row.d0)).toEqual(['West']);
    });

    it.todo('FIXED ignores the Category filter, EXCLUDE respects it (needs LODs, #24)');
});

describe('§2.3 percent of total: dimension filter vs table calc filter', () => {
    const view = { rows: [dim('p1', 'category')], columns: [sum('p2', 'sales')] };
    // Percent of total (step 8) over the marks the query returns
    const percentOfTotal = (rows: Row[]) => {
        const all = total(rows, 'm0');
        return new Map(rows.map((row) => [row.d0, Number(row.m0) / all]));
    };

    it('a dimension filter removes Technology before step 8: the rest adds up to 100%', () => {
        const { rows, grid } = run({
            ...view,
            filters: [listFilter('f1', 'category', 'dimension', ['Technology'], true)],
        });
        const shares = percentOfTotal(rows);
        const visible = grid.marks.map((mark) => shares.get(mark.d0) ?? 0);
        expect(visible).toHaveLength(2);
        expect(visible.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    });

    it('a table calc filter hides Technology after step 8: the rest adds up to about 30%', () => {
        const { rows, grid, compiled } = run({
            ...view,
            filters: [listFilter('f1', 'category', 'tableCalc', ['Technology'], true)],
        });
        // Step 8 still gets all three categories
        expect(rows).toHaveLength(3);
        expect(compiled.plan.post).toEqual([
            {
                kind: 'tableCalcFilter',
                filter: 'f1',
                column: 'd0',
                keep: { kind: 'list', values: ['Technology'], exclude: true },
            },
        ]);
        const shares = percentOfTotal(rows);
        const visible = grid.marks.map((mark) => shares.get(mark.d0) ?? 0);
        expect(grid.rows.map((line) => line.tuple)).toEqual([['Furniture'], ['Office Supplies']]);
        // (3,862 + 865.70) / 15,997.75
        expect(visible.reduce((a, b) => a + b, 0)).toBeCloseTo(0.2955, 4);
    });

    it('with a real percent of total (#23) the visible shares still add up to about 30%', () => {
        const share = {
            ...sum('p2', 'sales'),
            tableCalc: {
                quick: { type: 'percentOfTotal' as const },
                compute: { using: 'tableDown' as const },
            },
        };
        const { grid } = run({
            rows: view.rows,
            columns: [share],
            filters: [listFilter('f1', 'category', 'tableCalc', ['Technology'], true)],
        });
        const visible = grid.marks.map((mark) => Number(mark.$tc_p2));
        expect(visible).toHaveLength(2);
        expect(visible.reduce((a, b) => a + b, 0)).toBeCloseTo(0.2955, 4);
    });
});

describe('§2.4 running total and a date filter', () => {
    const view = {
        columns: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
        rows: [sum('p2', 'sales')],
    };
    const last6Months = {
        kind: 'relativeDate' as const,
        unit: 'month' as const,
        mode: 'lastN' as const,
        n: 6,
        includeNull: false,
    };
    const options = { now: '2024-12-31' };
    // Running sum (step 8) along the months the query returns
    const runningSums = (rows: Row[]) => {
        let running = 0;
        return new Map(rows.map((row) => [row.d0, (running += Number(row.m0))]));
    };

    it('a relative date filter (step 5): the running sum restarts at July 2024', () => {
        const { rows, grid } = run(
            {
                ...view,
                filters: [
                    { id: 'f1', field: 'order_date', stage: 'dimension', condition: last6Months },
                ],
            },
            options,
        );
        expect(rows.every((row) => String(row.d0) >= '2024-07-01')).toBe(true);
        const first = grid.marks[0];
        expect(first.d0).toBe('2024-07-01');
        expect(runningSums(rows).get(first.d0)).toBeCloseTo(Number(first.m0), 6);
    });

    it('a table calc filter (step 9): the first visible month already holds every month before it', () => {
        const { rows, grid } = run(
            {
                ...view,
                filters: [
                    {
                        id: 'f1',
                        field: 'order_date',
                        date: { mode: 'trunc', level: 'month' },
                        stage: 'tableCalc',
                        condition: last6Months,
                    },
                ],
            },
            options,
        );
        // All 24 months reach step 8, the earlier ones are hidden afterwards
        expect(rows).toHaveLength(24);
        expect(grid.marks.map((mark) => mark.d0)).toEqual(
            rows.filter((row) => String(row.d0) >= '2024-07-01').map((row) => row.d0),
        );
        const first = grid.marks[0];
        const throughJuly = total(
            rows.filter((row) => String(row.d0) <= '2024-07-01'),
            'm0',
        );
        expect(runningSums(rows).get(first.d0)).toBeCloseTo(throughJuly, 6);
        expect(throughJuly).toBeGreaterThan(Number(first.m0));
    });

    it('with a real running total (#23) the first visible month holds every month before it', () => {
        const running = {
            ...sum('p2', 'sales'),
            tableCalc: {
                quick: { type: 'runningTotal' as const, aggregation: 'sum' as const },
                compute: { using: 'tableAcross' as const },
            },
        };
        const filters: Filter[] = [
            {
                id: 'f1',
                field: 'order_date',
                date: { mode: 'trunc', level: 'month' },
                stage: 'tableCalc',
                condition: last6Months,
            },
        ];
        const { rows, grid } = run({ ...view, rows: [running], filters }, options);
        const throughJuly = total(
            rows.filter((row) => String(row.d0) <= '2024-07-01'),
            'm0',
        );
        expect(grid.marks[0].d0).toBe('2024-07-01');
        expect(Number(grid.marks[0].$tc_p2)).toBeCloseTo(throughJuly, 6);
        expect(Number(grid.marks.at(-1)?.$tc_p2)).toBeCloseTo(total(rows, 'm0'), 6);
    });
});

describe('§2.5 a measure filter runs before grand totals', () => {
    const view = { rows: [dim('p1', 'customer_name')], columns: [sum('p2', 'sales')] };
    const allSales = 15997.75;

    it('the measure filter (step 7) removes loss-making customers before the total (step 8)', () => {
        const { rows } = run({
            ...view,
            filters: [
                {
                    id: 'f1',
                    field: 'profit',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'formula', formula: 'SUM([Profit]) > 0' },
                },
            ],
        });
        // Lucia Russo and Gustavo Peña lose money
        expect(rows).toHaveLength(10);
        expect(total(rows, 'm0')).toBeCloseTo(allSales - 1261.6 - 274, 2);
    });

    it('a table calc filter hiding the same customers leaves the total at the full value', () => {
        const { rows, grid } = run({
            ...view,
            filters: [
                {
                    id: 'f1',
                    field: 'profit',
                    stage: 'tableCalc',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 0, includeNull: false },
                },
            ],
        });
        expect(total(rows, 'm0')).toBeCloseTo(allSales, 2);
        expect(grid.marks).toHaveLength(10);
    });

    it('architecture.md §7.5: Region × Category with SUM(Profit) > 0 totals 13,532.75', () => {
        const { rows } = run({
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            columns: [sum('p3', 'sales')],
            filters: [
                {
                    id: 'f1',
                    field: 'profit',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'formula', formula: 'SUM([Profit]) > 0' },
                },
            ],
        });
        expect(total(rows, 'm0')).toBeCloseTo(13532.75, 2);
    });
});

describe('§2.6 reference lines average the bars that are left', () => {
    const view = { rows: [dim('p1', 'customer_name')], columns: [sum('p2', 'sales')] };
    const average = (marks: Row[]) => total(marks, 'm0') / marks.length;

    it('a measure filter and a table calc filter leave the same bars for step 10', () => {
        const measure = run({
            ...view,
            filters: [
                {
                    id: 'f1',
                    field: 'sales',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 1000, includeNull: false },
                },
            ],
        });
        const tableCalc = run({
            ...view,
            filters: [
                {
                    id: 'f1',
                    field: 'sales',
                    stage: 'tableCalc',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 1000, includeNull: false },
                },
            ],
        });
        // The measure filter drops rows from the query, the table calc filter only hides them
        expect(measure.rows).toHaveLength(9);
        expect(tableCalc.rows).toHaveLength(12);
        expect(tableCalc.grid.marks).toEqual(measure.grid.marks);
        expect(average(tableCalc.grid.marks)).toBeCloseTo(average(measure.rows), 6);
    });

    it('runPostSteps hides marks without changing the ones it keeps', () => {
        const rows = [
            { d0: 'a', m0: 1 },
            { d0: 'b', m0: 2 },
        ];
        const kept = runPostSteps(
            [
                {
                    kind: 'tableCalcFilter',
                    filter: 'f1',
                    column: 'm0',
                    keep: { kind: 'range', min: 2, includeNull: false },
                },
            ],
            rows,
        );
        expect(kept).toEqual([{ d0: 'b', m0: 2 }]);
        expect(rows).toHaveLength(2);
    });
});

describe('§2.7 data source filter vs extract filter', () => {
    const view = { rows: [dim('p1', 'region')], columns: [sum('p2', 'sales')] };
    const westOnly = {
        id: 'ds1',
        field: 'region',
        condition: { kind: 'list' as const, values: ['West'], exclude: false },
    };
    const regions = (rows: Row[]) => rows.map((row) => row.d0);

    // Step 1 runs where src/data builds the table: the rows are gone from it
    function buildExtract(dataSource: DataSource) {
        const { predicates, diagnostics } = extractFilterPredicates(dataSource);
        expect(diagnostics).toEqual([]);
        const where =
            predicates.length > 0 ? ` WHERE ${predicates.map((p) => `(${p})`).join(' AND ')}` : '';
        db.run(`CREATE OR REPLACE TABLE extract_orders AS SELECT * FROM dsv_orders${where}`);
    }

    it('removing an extract filter changes nothing until the extract is built again', () => {
        const withFilter = { ...ordersDataSource, extractFilters: [westOnly] };
        buildExtract(withFilter);
        const source = { source: 'extract_orders' };
        expect(regions(run(view, source, withFilter).rows)).toEqual(['West']);

        // The filter is removed from the spec, but the rows aren't in the table
        expect(regions(run(view, source, ordersDataSource).rows)).toEqual(['West']);

        // Rebuilt ("refreshed"): the rows are back
        buildExtract(ordersDataSource);
        expect(regions(run(view, source, ordersDataSource).rows)).toEqual([
            'East',
            'North',
            'South',
            'West',
        ]);
    });

    it('removing a data source filter brings the rows back right away', () => {
        const withFilter = { ...ordersDataSource, dataSourceFilters: [westOnly] };
        const filtered = run(view, {}, withFilter);
        expect(regions(filtered.rows)).toEqual(['West']);
        expect(filtered.compiled.sql).toContain('dsf AS');

        expect(regions(run(view, {}, ordersDataSource).rows)).toEqual([
            'East',
            'North',
            'South',
            'West',
        ]);
    });
});
