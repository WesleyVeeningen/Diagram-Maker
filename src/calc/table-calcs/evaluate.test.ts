// The worked examples of calculations.md §3.3–3.5 on plain arrays: addressing resolved
// from the layout, the quick calc as an expression, evaluated on the marks.
import type { Addressing, QuickTableCalc, Scalar } from '../../spec/index.ts';
import { resolveAddressing, type ViewDimension } from './addressing.ts';
import { evaluateTableCalc, evaluateTableCalcs } from './evaluate.ts';
import { rank } from './functions.ts';
import { quickExpression } from './quick.ts';
import type { Mark, ResolvedTableCalc, TcExpr } from './types.ts';

const dimension = (
    column: string,
    place: ViewDimension['place'],
    direction: 'asc' | 'desc' = 'asc',
): ViewDimension => ({ column, field: column, place, order: [{ column, direction }] });

const region = dimension('region', 'rows');
const category = dimension('category', 'rows');
const year = dimension('year', 'columns');

// §3.3: Region on Rows, Year on Columns, SUM(Sales)
const regionYear: Mark[] = [
    { region: 'East', year: 2023, sales: 300 },
    { region: 'East', year: 2024, sales: 400 },
    { region: 'West', year: 2023, sales: 380 },
    { region: 'West', year: 2024, sales: 340 },
];

// §3.5: Region and Category on Rows, Year on Columns
const threeDimensions: Mark[] = [
    { region: 'East', category: 'Furniture', year: 2023, sales: 100 },
    { region: 'East', category: 'Furniture', year: 2024, sales: 150 },
    { region: 'East', category: 'Tech', year: 2023, sales: 200 },
    { region: 'East', category: 'Tech', year: 2024, sales: 250 },
    { region: 'West', category: 'Furniture', year: 2023, sales: 80 },
    { region: 'West', category: 'Furniture', year: 2024, sales: 120 },
    { region: 'West', category: 'Tech', year: 2023, sales: 300 },
    { region: 'West', category: 'Tech', year: 2024, sales: 220 },
];

const sales: TcExpr = { op: 'column', column: 'sales' };

function calcFor(expr: TcExpr, compute: Addressing, dimensions: ViewDimension[]) {
    const { addressing, partitioning, missing } = resolveAddressing(compute, dimensions);
    expect(missing).toEqual([]);
    const calc: ResolvedTableCalc = {
        column: 'tc',
        expr,
        partitionBy: partitioning.map((d) => d.column),
        orderBy: addressing.flatMap((d) => d.order),
    };
    return calc;
}

function runQuick(
    quick: QuickTableCalc,
    compute: Addressing,
    marks: Mark[],
    dimensions: ViewDimension[],
) {
    return evaluateTableCalc(marks, calcFor(quickExpression(quick, sales), compute, dimensions));
}

// The result as the doc's table: one line per row header, the years in order
function table(marks: Mark[], rowColumns: string[]): Record<string, Scalar[]> {
    const lines: Record<string, Scalar[]> = {};
    for (const mark of marks) {
        const key = rowColumns.map((column) => mark[column]).join(' ');
        (lines[key] ??= []).push(mark.tc);
    }
    return lines;
}

const rounded = (lines: Record<string, Scalar[]>, digits = 4) =>
    Object.fromEntries(
        Object.entries(lines).map(([key, values]) => [
            key,
            values.map((v) => (typeof v === 'number' ? Number(v.toFixed(digits)) : v)),
        ]),
    );

const runningSum: QuickTableCalc = { type: 'runningTotal', aggregation: 'sum' };

describe('calculations.md §3.3: Region × Year', () => {
    const dims = [year, region];

    it('running total, Table (across)', () => {
        const result = runQuick(runningSum, { using: 'tableAcross' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [300, 700], West: [380, 720] });
    });

    it('running total, Table (down)', () => {
        const result = runQuick(runningSum, { using: 'tableDown' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [300, 400], West: [680, 740] });
    });

    it('running total, Table (across then down)', () => {
        const result = runQuick(runningSum, { using: 'tableAcrossThenDown' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [300, 700], West: [1080, 1420] });
    });

    it('percent of total, Table (across then down)', () => {
        const quick: QuickTableCalc = { type: 'percentOfTotal' };
        const result = runQuick(quick, { using: 'tableAcrossThenDown' }, regionYear, dims);
        expect(rounded(table(result, ['region']))).toEqual({
            East: [0.2113, 0.2817],
            West: [0.2676, 0.2394],
        });
    });

    it('percent of total, Table (across)', () => {
        const quick: QuickTableCalc = { type: 'percentOfTotal' };
        const result = runQuick(quick, { using: 'tableAcross' }, regionYear, dims);
        expect(rounded(table(result, ['region']))).toEqual({
            East: [0.4286, 0.5714],
            West: [0.5278, 0.4722],
        });
    });

    it('difference, Table (across)', () => {
        const quick: QuickTableCalc = { type: 'difference', relativeTo: 'previous' };
        const result = runQuick(quick, { using: 'tableAcross' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [null, 100], West: [null, -40] });
    });

    it('percent difference, Table (across)', () => {
        const quick: QuickTableCalc = { type: 'percentDifference', relativeTo: 'previous' };
        const result = runQuick(quick, { using: 'tableAcross' }, regionYear, dims);
        expect(rounded(table(result, ['region']))).toEqual({
            East: [null, 0.3333],
            West: [null, -0.1053],
        });
    });

    it('rank, Table (down), descending', () => {
        const quick: QuickTableCalc = { type: 'rank', direction: 'desc', variant: 'competition' };
        const result = runQuick(quick, { using: 'tableDown' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [2, 1], West: [1, 2] });
    });

    it('rank, Table (across then down)', () => {
        const quick: QuickTableCalc = { type: 'rank', direction: 'desc', variant: 'competition' };
        const result = runQuick(quick, { using: 'tableAcrossThenDown' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [4, 1], West: [2, 3] });
    });

    it('moving average, previous 1 and current, Table (across)', () => {
        const quick: QuickTableCalc = {
            type: 'movingCalc',
            aggregation: 'avg',
            previous: 1,
            next: 0,
            includeCurrent: true,
        };
        const result = runQuick(quick, { using: 'tableAcross' }, regionYear, dims);
        expect(table(result, ['region'])).toEqual({ East: [300, 350], West: [380, 360] });
    });

    it("doesn't change the marks it was given", () => {
        const before = JSON.stringify(regionYear);
        runQuick(runningSum, { using: 'tableAcross' }, regionYear, dims);
        expect(JSON.stringify(regionYear)).toBe(before);
    });
});

describe('calculations.md §3.4: rank ties', () => {
    const values = [50, 40, 40, 30];

    it.each([
        ['competition', [1, 2, 2, 4]],
        ['modified', [1, 3, 3, 4]],
        ['dense', [1, 2, 2, 3]],
        ['unique', [1, 2, 3, 4]],
    ] as const)('%s, descending', (kind, expected) => {
        expect(rank(values, 'desc', kind)).toEqual(expected);
    });

    it('percentile, ascending (the default)', () => {
        const result = rank(values, 'asc', 'percentile') as number[];
        expect(result.map((v) => Number(v.toFixed(2)))).toEqual([1, 0.67, 0.67, 0]);
    });

    it('leaves nulls out of the ranking', () => {
        expect(rank([50, null, 30, 30], 'desc', 'competition')).toEqual([1, null, 2, 2]);
        expect(rank([50, null, 30], 'asc', 'percentile')).toEqual([1, null, 0]);
        expect(rank([7], 'asc', 'percentile')).toEqual([1]);
    });

    it('RANK_UNIQUE breaks ties in partition order', () => {
        expect(rank([40, 50, 40], 'desc', 'unique')).toEqual([2, 1, 3]);
    });

    it('rank direction comes from the quick calc', () => {
        const marks = values.map((value, index) => ({ i: index, sales: value }));
        const dims = [dimension('i', 'rows')];
        const quick: QuickTableCalc = { type: 'rank', direction: 'asc', variant: 'dense' };
        const result = runQuick(quick, { using: 'tableDown' }, marks, dims);
        expect(result.map((mark) => mark.tc)).toEqual([3, 2, 2, 1]);
    });
});

describe('calculations.md §3.5: addressing with three dimensions', () => {
    const dims = [year, region, category];
    const rows = ['region', 'category'];

    it('running total, Pane (down)', () => {
        const result = runQuick(runningSum, { using: 'paneDown' }, threeDimensions, dims);
        expect(table(result, rows)).toEqual({
            'East Furniture': [100, 150],
            'East Tech': [300, 400],
            'West Furniture': [80, 120],
            'West Tech': [380, 340],
        });
    });

    it('running total, Table (down)', () => {
        const result = runQuick(runningSum, { using: 'tableDown' }, threeDimensions, dims);
        expect(table(result, rows)).toEqual({
            'East Furniture': [100, 150],
            'East Tech': [300, 400],
            'West Furniture': [380, 520],
            'West Tech': [680, 740],
        });
    });

    it('running total, Specific Dimensions = {Region}', () => {
        const compute: Addressing = { using: 'specific', fields: [{ field: 'region' }] };
        const result = runQuick(runningSum, compute, threeDimensions, dims);
        expect(table(result, rows)).toEqual({
            'East Furniture': [100, 150],
            'East Tech': [200, 250],
            'West Furniture': [180, 270],
            'West Tech': [500, 470],
        });
    });

    it('Specific Dimensions {Region, Category} restarting every Region is Pane (down)', () => {
        const compute: Addressing = {
            using: 'specific',
            fields: [{ field: 'region' }, { field: 'category' }],
            restartEvery: { field: 'region' },
        };
        const specific = runQuick(runningSum, compute, threeDimensions, dims);
        const pane = runQuick(runningSum, { using: 'paneDown' }, threeDimensions, dims);
        expect(specific).toEqual(pane);
    });
});

describe('addressing', () => {
    const dims = [year, region, category];
    const columns = (compute: Addressing) => {
        const result = resolveAddressing(compute, dims);
        return {
            addressing: result.addressing.map((d) => d.column),
            partitioning: result.partitioning.map((d) => d.column),
        };
    };

    it.each([
        ['tableAcross', ['year'], ['region', 'category']],
        ['tableDown', ['region', 'category'], ['year']],
        ['tableAcrossThenDown', ['region', 'category', 'year'], []],
        ['tableDownThenAcross', ['year', 'region', 'category'], []],
        ['paneAcross', ['year'], ['region', 'category']],
        ['paneDown', ['category'], ['year', 'region']],
        ['paneAcrossThenDown', ['category', 'year'], ['region']],
        ['paneDownThenAcross', ['year', 'category'], ['region']],
        ['cell', [], ['year', 'region', 'category']],
    ] as const)('%s', (using, addressing, partitioning) => {
        expect(columns({ using })).toEqual({ addressing, partitioning });
    });

    it('Pages and the Marks card partition Table and Pane calcs', () => {
        const color = dimension('segment', 'marks');
        const page = dimension('quarter', 'pages');
        const result = resolveAddressing({ using: 'tableAcross' }, [year, color, page]);
        expect(result.addressing.map((d) => d.column)).toEqual(['year']);
        expect(result.partitioning.map((d) => d.column)).toEqual(['segment', 'quarter']);
    });

    it('at the level of the outer dimension, the inner ones partition', () => {
        const compute: Addressing = {
            using: 'specific',
            fields: [{ field: 'year' }, { field: 'region' }],
            atLevel: { field: 'year' },
        };
        expect(columns(compute)).toEqual({
            addressing: ['year'],
            partitioning: ['region', 'category'],
        });
    });

    it('matches Specific Dimensions by field and date option', () => {
        const yearPart: ViewDimension = {
            ...year,
            field: 'order_date',
            date: { mode: 'part', part: 'year' },
        };
        const found = resolveAddressing(
            { using: 'specific', fields: [{ field: 'order_date', date: yearPart.date }] },
            [yearPart, region],
        );
        expect(found.addressing).toEqual([yearPart]);
        const other = resolveAddressing({ using: 'specific', fields: [{ field: 'order_date' }] }, [
            yearPart,
            region,
        ]);
        expect(other.missing).toEqual([{ ref: { field: 'order_date' }, key: 'fields', index: 0 }]);
    });

    it('orders by the view: a descending header runs the calc in that order', () => {
        const down = dimension('region', 'rows', 'desc');
        const result = runQuick(runningSum, { using: 'tableDown' }, regionYear, [year, down]);
        expect(table(result, ['region'])).toEqual({ East: [680, 740], West: [380, 340] });
    });
});

// ---------------------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------------------

const call = (fn: string, ...args: TcExpr[]): TcExpr => ({ op: 'call', fn, args });
const value = (v: Scalar): TcExpr => ({ op: 'value', value: v });

// One partition, ordered by i
function run(expr: TcExpr, values: Scalar[]): Scalar[] {
    const marks = values.map((v, i) => ({ i, v }));
    const calc: ResolvedTableCalc = {
        column: 'tc',
        expr,
        partitionBy: [],
        orderBy: [{ column: 'i', direction: 'asc' }],
    };
    return evaluateTableCalc(marks, calc).map((mark) => mark.tc);
}

const v: TcExpr = { op: 'column', column: 'v' };

describe('table calc functions', () => {
    it('RUNNING_* skip nulls', () => {
        const values = [null, 4, null, 2, 6];
        expect(run(call('RUNNING_SUM', v), values)).toEqual([null, 4, 4, 6, 12]);
        expect(run(call('RUNNING_AVG', v), values)).toEqual([null, 4, 4, 3, 4]);
        expect(run(call('RUNNING_COUNT', v), values)).toEqual([0, 1, 1, 2, 3]);
        expect(run(call('RUNNING_MIN', v), values)).toEqual([null, 4, 4, 2, 2]);
        expect(run(call('RUNNING_MAX', v), values)).toEqual([null, 4, 4, 4, 6]);
    });

    it('WINDOW_* default to the whole partition and shrink at the edges', () => {
        const values = [1, 2, 3, 4];
        expect(run(call('WINDOW_SUM', v), values)).toEqual([10, 10, 10, 10]);
        expect(run(call('WINDOW_SUM', v, value(-1), value(1)), values)).toEqual([3, 6, 9, 7]);
        expect(run(call('WINDOW_MAX', v, value(1), value(2)), values)).toEqual([3, 4, 4, null]);
        expect(run(call('WINDOW_COUNT', v, value(1), value(2)), values)).toEqual([2, 2, 1, 0]);
        expect(run(call('WINDOW_MEDIAN', v), values)).toEqual([2.5, 2.5, 2.5, 2.5]);
        expect(run(call('WINDOW_PERCENTILE', v, value(0.25)), values)).toEqual([
            1.75, 1.75, 1.75, 1.75,
        ]);
        expect(run(call('WINDOW_VARP', v), values)).toEqual([1.25, 1.25, 1.25, 1.25]);
    });

    it('WINDOW_* bounds can be expressions, like FIRST() and LAST()', () => {
        const values = [1, 2, 3, 4];
        const toHere = call('WINDOW_SUM', v, call('FIRST'), value(0));
        expect(run(toHere, values)).toEqual([1, 3, 6, 10]);
    });

    it('WINDOW_CORR and WINDOW_COVAR use pairs where both values are there', () => {
        const values = [1, 2, 3];
        const double: TcExpr = { op: 'binary', operator: '*', left: v, right: value(2) };
        expect(run(call('WINDOW_CORR', v, double), values)[0]).toBeCloseTo(1);
        expect(run(call('WINDOW_COVARP', v, double), values)[0]).toBeCloseTo(4 / 3);
    });

    it('LOOKUP is NULL outside the partition', () => {
        const values = [10, 20, 30];
        expect(run(call('LOOKUP', v, value(-1)), values)).toEqual([null, 10, 20]);
        expect(run(call('LOOKUP', v, value(2)), values)).toEqual([30, null, null]);
        expect(run(call('LOOKUP', v, call('FIRST')), values)).toEqual([10, 10, 10]);
        expect(run(call('LOOKUP', v, call('LAST')), values)).toEqual([30, 30, 30]);
    });

    it('INDEX, FIRST, LAST and SIZE', () => {
        const values = [7, 8, 9];
        expect(run(call('INDEX'), values)).toEqual([1, 2, 3]);
        expect(run(call('FIRST'), values)).toEqual([0, -1, -2]);
        expect(run(call('LAST'), values)).toEqual([2, 1, 0]);
        expect(run(call('SIZE'), values)).toEqual([3, 3, 3]);
    });

    it('PREVIOUS_VALUE reads the calc itself on the mark before', () => {
        // PREVIOUS_VALUE(0) + v: a running sum
        const expr: TcExpr = {
            op: 'binary',
            operator: '+',
            left: call('PREVIOUS_VALUE', value(0)),
            right: v,
        };
        expect(run(expr, [1, 2, 3])).toEqual([1, 3, 6]);
        // PREVIOUS_VALUE(1) * 2, under a scalar function
        const doubling = call('ABS', {
            op: 'binary',
            operator: '*',
            left: call('PREVIOUS_VALUE', value(1)),
            right: value(-2),
        });
        expect(run(doubling, [0, 0, 0])).toEqual([2, 4, 8]);
    });

    it('operators follow the SQL semantics', () => {
        const divide: TcExpr = { op: 'binary', operator: '/', left: v, right: value(0) };
        expect(run(divide, [1, null])).toEqual([null, null]);
        const and: TcExpr = {
            op: 'binary',
            operator: 'AND',
            left: { op: 'binary', operator: '>', left: v, right: value(1) },
            right: value(null),
        };
        expect(run(and, [0, 2])).toEqual([false, null]);
        const days: TcExpr = {
            op: 'binary',
            operator: '-',
            left: v,
            right: call('LOOKUP', v, value(-1)),
        };
        expect(run(days, ['2024-02-28', '2024-03-01'])).toEqual([null, 2]);
        const later: TcExpr = { op: 'binary', operator: '+', left: v, right: value(1) };
        expect(run(later, ['2024-02-28'])).toEqual(['2024-02-29']);
    });

    it('IF, CASE and IN on top of a table calc', () => {
        const index = call('INDEX');
        const expr: TcExpr = {
            op: 'if',
            branches: [
                {
                    condition: { op: 'binary', operator: '=', left: index, right: value(1) },
                    then: value('first'),
                },
            ],
            else: {
                op: 'case',
                subject: index,
                whens: [{ value: value(2), then: value('second') }],
                else: {
                    op: 'if',
                    branches: [
                        {
                            condition: {
                                op: 'in',
                                operand: index,
                                values: [value(3), value(null)],
                                negated: false,
                            },
                            then: value('third'),
                        },
                    ],
                    else: value('later'),
                },
            },
        };
        expect(run(expr, [0, 0, 0, 0])).toEqual(['first', 'second', 'third', 'later']);
    });

    it('scalar functions on top of a table calc', () => {
        const values = [1.25, null, -2.5];
        expect(run(call('ZN', call('LOOKUP', v, value(0))), values)).toEqual([1.25, 0, -2.5]);
        expect(run(call('ROUND', v, value(1)), values)).toEqual([1.3, null, -2.5]);
        expect(run(call('ROUND', v), values)).toEqual([1, null, -3]);
        expect(run(call('SQRT', v), values)).toEqual([Math.sqrt(1.25), null, null]);
        expect(
            run(
                call(
                    'IIF',
                    { op: 'binary', operator: '>', left: v, right: value(0) },
                    value('up'),
                    value('down'),
                ),
                values,
            ),
        ).toEqual(['up', null, 'down']);
    });
});

describe('nested table calcs', () => {
    it('a later calc reads the column of an earlier one', () => {
        const marks = [1, 2, 3, 4].map((sales, i) => ({ i, group: i < 2 ? 'a' : 'b', sales }));
        const order = [{ column: 'i', direction: 'asc' as const }];
        const inner: ResolvedTableCalc = {
            column: 'running',
            expr: call('RUNNING_SUM', sales),
            partitionBy: [],
            orderBy: order,
        };
        // Its own addressing: restarts every group
        const outer: ResolvedTableCalc = {
            column: 'tc',
            expr: call('RUNNING_SUM', { op: 'column', column: 'running' }),
            partitionBy: ['group'],
            orderBy: order,
        };
        const result = evaluateTableCalcs(marks, [inner, outer]);
        expect(result.map((mark) => mark.running)).toEqual([1, 3, 6, 10]);
        expect(result.map((mark) => mark.tc)).toEqual([1, 4, 6, 16]);
    });
});
