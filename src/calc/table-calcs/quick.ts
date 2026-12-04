// Quick table calcs (the pill menu) as table calc expressions, following the formulas in
// calculations.md §3.2. `input` is the pill's own value, like SUM(Sales) per mark.
import type { DataType, QuickTableCalc } from '../../spec/index.ts';
import type { TcExpr } from './types.ts';

const call = (fn: string, ...args: TcExpr[]): TcExpr => ({ op: 'call', fn, args });
const value = (v: number | string): TcExpr => ({ op: 'value', value: v });
const minus = (left: TcExpr, right: TcExpr): TcExpr => ({
    op: 'binary',
    operator: '-',
    left,
    right,
});
const divide = (left: TcExpr, right: TcExpr): TcExpr => ({
    op: 'binary',
    operator: '/',
    left,
    right,
});

// The mark a difference compares with: LOOKUP(x, -1), LOOKUP(x, FIRST()), ...
function relativeOffset(relativeTo: 'previous' | 'next' | 'first' | 'last'): TcExpr {
    switch (relativeTo) {
        case 'previous':
            return value(-1);
        case 'next':
            return value(1);
        case 'first':
            return call('FIRST');
        case 'last':
            return call('LAST');
    }
}

// `total` is the input's TOTAL() for the partition, or undefined when there is no totals
// query for it (a table calc input, or disaggregated measures). WINDOW_SUM stands in
// then; for sums it is the same number.
export function quickExpression(quick: QuickTableCalc, input: TcExpr, total?: TcExpr): TcExpr {
    switch (quick.type) {
        case 'runningTotal':
            return call(`RUNNING_${quick.aggregation.toUpperCase()}`, input);
        case 'difference': {
            const zn = call('ZN', input);
            return minus(zn, call('LOOKUP', zn, relativeOffset(quick.relativeTo)));
        }
        case 'percentDifference': {
            const zn = call('ZN', input);
            const other = call('LOOKUP', zn, relativeOffset(quick.relativeTo));
            return divide(minus(zn, other), call('ABS', other));
        }
        case 'percentOfTotal':
            return divide(input, total ?? call('WINDOW_SUM', input));
        case 'rank': {
            const fn = {
                competition: 'RANK',
                modified: 'RANK_MODIFIED',
                dense: 'RANK_DENSE',
                unique: 'RANK_UNIQUE',
            }[quick.variant];
            return call(fn, input, value(quick.direction));
        }
        case 'percentile':
            return call('RANK_PERCENTILE', input, value(quick.direction));
        case 'movingCalc': {
            const fn = `WINDOW_${quick.aggregation.toUpperCase()}`;
            const window = (start: number, end: number) =>
                call(fn, input, value(start), value(end));
            if (quick.includeCurrent) return window(-quick.previous, quick.next);
            // Without the current mark: the marks before it and the marks after it
            return movingWithoutCurrent(quick.aggregation, input, quick.previous, quick.next);
        }
    }
}

// A moving calc that leaves the current mark out: combine the window before it and the
// window after it. With nothing on one side, the other side alone.
function movingWithoutCurrent(
    aggregation: 'sum' | 'avg' | 'min' | 'max',
    input: TcExpr,
    previous: number,
    next: number,
): TcExpr {
    const window = (fn: string, start: number, end: number) =>
        call(`WINDOW_${fn}`, input, value(start), value(end));
    const sides: [number, number][] = [];
    if (previous > 0) sides.push([-previous, -1]);
    if (next > 0) sides.push([1, next]);
    if (sides.length === 0) return { op: 'value', value: null };

    if (aggregation === 'avg') {
        // Sum of both sides over the count of both sides
        const add = (fn: string) =>
            sides
                .map(([start, end]) => call('ZN', window(fn, start, end)))
                .reduce((left, right) => ({ op: 'binary', operator: '+', left, right }));
        return divide(add('SUM'), add('COUNT'));
    }
    const fn = aggregation.toUpperCase();
    const parts = sides.map(([start, end]) => window(fn, start, end));
    if (parts.length === 1) return parts[0];
    if (aggregation === 'sum') {
        // NULL only when both sides are empty
        const either = parts.map((part) => call('ZN', part));
        const sum: TcExpr = { op: 'binary', operator: '+', left: either[0], right: either[1] };
        return {
            op: 'if',
            branches: [
                {
                    condition: {
                        op: 'binary',
                        operator: 'AND',
                        left: call('ISNULL', parts[0]),
                        right: call('ISNULL', parts[1]),
                    },
                    then: { op: 'value', value: null },
                },
            ],
            else: sum,
        };
    }
    // MIN and MAX of two values are NULL when either is: take the side that has a value
    return call('IFNULL', call(fn, parts[0], call('IFNULL', parts[1], parts[0])), parts[1]);
}

// Pill and axis captions, like "Running Sum of SUM(Sales)"
export function quickCaption(quick: QuickTableCalc, caption: string): string {
    switch (quick.type) {
        case 'runningTotal': {
            const names = { sum: 'Sum', avg: 'Avg', min: 'Min', max: 'Max' };
            return `Running ${names[quick.aggregation]} of ${caption}`;
        }
        case 'difference':
            return `Difference in ${caption}`;
        case 'percentDifference':
            return `% Difference in ${caption}`;
        case 'percentOfTotal':
            return `% of Total ${caption}`;
        case 'rank':
            return `Rank of ${caption}`;
        case 'percentile':
            return `Percentile of ${caption}`;
        case 'movingCalc': {
            const names = { sum: 'Sum', avg: 'Avg', min: 'Min', max: 'Max' };
            return `Moving ${names[quick.aggregation]} of ${caption}`;
        }
    }
}

// The type of a quick table calc's values, from the type of its input
export function quickDataType(quick: QuickTableCalc, input: DataType): DataType {
    switch (quick.type) {
        case 'rank':
            return 'integer';
        case 'percentile':
        case 'percentOfTotal':
        case 'percentDifference':
            return 'float';
        case 'movingCalc':
            return quick.aggregation === 'avg' ? 'float' : input;
        case 'runningTotal':
            return quick.aggregation === 'avg' ? 'float' : input;
        case 'difference':
            return input;
    }
}
