// The JS side of the calc functions a table calc can use: window aggregates (RUNNING_*,
// WINDOW_*), ranks, and the scalar functions that can sit on top of a table calc, like
// ZN(LOOKUP(...)) or ROUND(RUNNING_AVG(...), 2). Semantics follow src/calc/sql, so a value
// is the same whether DuckDB or JS computes it: nulls are skipped by aggregates, x / 0 is
// NULL, and an undefined result (SQRT(-1), LN(0)) is NULL instead of NaN.
import { compareValues } from '../../compiler/assemble.ts';
import type { Scalar } from '../../spec/index.ts';

// ---------------------------------------------------------------------------------------
// Aggregates over a window of marks
// ---------------------------------------------------------------------------------------

function numbers(values: Scalar[]): number[] {
    return values.filter((value): value is number => typeof value === 'number');
}

function sum(values: number[]): number | null {
    if (values.length === 0) return null;
    let total = 0;
    for (const value of values) total += value;
    return total;
}

function average(values: number[]): number | null {
    const total = sum(values);
    return total === null ? null : total / values.length;
}

// Sample (n - 1) or population (n) variance
function variance(values: number[], sample: boolean): number | null {
    const n = values.length;
    if (n === 0 || (sample && n === 1)) return null;
    const mean = average(values)!;
    let squares = 0;
    for (const value of values) squares += (value - mean) ** 2;
    return squares / (sample ? n - 1 : n);
}

// Linear interpolation between the closest ranks, like PERCENTILE_CONT and MEDIAN
function percentile(values: number[], fraction: number): number | null {
    if (values.length === 0 || fraction < 0 || fraction > 1) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const position = fraction * (sorted.length - 1);
    const low = Math.floor(position);
    const high = Math.ceil(position);
    return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

// Pairs where both values are numbers
function pairs(a: Scalar[], b: Scalar[]): [number[], number[]] {
    const xs: number[] = [];
    const ys: number[] = [];
    a.forEach((x, i) => {
        const y = b[i];
        if (typeof x === 'number' && typeof y === 'number') {
            xs.push(x);
            ys.push(y);
        }
    });
    return [xs, ys];
}

function covariance(a: Scalar[], b: Scalar[], sample: boolean): number | null {
    const [xs, ys] = pairs(a, b);
    const n = xs.length;
    if (n === 0 || (sample && n === 1)) return null;
    const meanX = average(xs)!;
    const meanY = average(ys)!;
    let total = 0;
    for (let i = 0; i < n; i++) total += (xs[i] - meanX) * (ys[i] - meanY);
    return total / (sample ? n - 1 : n);
}

function correlation(a: Scalar[], b: Scalar[]): number | null {
    const [xs, ys] = pairs(a, b);
    const spreadX = variance(xs, false);
    const spreadY = variance(ys, false);
    if (!spreadX || !spreadY) return null;
    return covariance(xs, ys, false)! / Math.sqrt(spreadX * spreadY);
}

// Min or max of any comparable values (numbers, text, dates as ISO text)
function extreme(values: Scalar[], sign: 1 | -1): Scalar {
    let best: Scalar = null;
    for (const value of values) {
        if (value === null) continue;
        if (best === null || sign * compareValues(value, best) > 0) best = value;
    }
    return best;
}

// The window aggregates, by the name after RUNNING_ or WINDOW_. `extra` holds the
// arguments between the expression and the window bounds: the second expression of CORR
// and COVAR, the fraction of PERCENTILE.
export const windowAggregates: Record<string, (values: Scalar[], extra: Scalar[][]) => Scalar> = {
    SUM: (values) => sum(numbers(values)),
    AVG: (values) => average(numbers(values)),
    MIN: (values) => extreme(values, -1),
    MAX: (values) => extreme(values, 1),
    COUNT: (values) => values.filter((value) => value !== null).length,
    MEDIAN: (values) => percentile(numbers(values), 0.5),
    PERCENTILE: (values, [fraction]) =>
        typeof fraction?.[0] === 'number' ? percentile(numbers(values), fraction[0]) : null,
    STDEV: (values) => sqrt(variance(numbers(values), true)),
    STDEVP: (values) => sqrt(variance(numbers(values), false)),
    VAR: (values) => variance(numbers(values), true),
    VARP: (values) => variance(numbers(values), false),
    CORR: (values, [other]) => correlation(values, other),
    COVAR: (values, [other]) => covariance(values, other, true),
    COVARP: (values, [other]) => covariance(values, other, false),
};

// How many expressions a window aggregate takes before its start and end
export function windowExpressionCount(name: string): number {
    return name === 'CORR' || name === 'COVAR' || name === 'COVARP' || name === 'PERCENTILE'
        ? 2
        : 1;
}

function sqrt(value: number | null): number | null {
    return value === null || value < 0 ? null : Math.sqrt(value);
}

// ---------------------------------------------------------------------------------------
// Ranks (calculations.md §3.4)
// ---------------------------------------------------------------------------------------

export type RankKind = 'competition' | 'modified' | 'dense' | 'unique' | 'percentile';

// Ranks of the values of one partition, which is already in addressing order. Nulls are
// left out and get a null rank. Ties:
// - competition (RANK): 1, 2, 2, 4
// - modified (RANK_MODIFIED): 1, 3, 3, 4
// - dense (RANK_DENSE): 1, 2, 2, 3
// - unique (RANK_UNIQUE): 1, 2, 3, 4, ties broken by partition order
// - percentile (RANK_PERCENTILE): (modified rank - 1) / (n - 1), so the lowest value is 0
//   and the highest 1 when ascending. A single value is 1.
export function rank(values: Scalar[], direction: 'asc' | 'desc', kind: RankKind): Scalar[] {
    const ranked = values
        .map((value, index) => ({ value, index }))
        .filter((item) => item.value !== null);
    const sign = direction === 'asc' ? 1 : -1;
    // Stable, so equal values keep their partition order (RANK_UNIQUE)
    ranked.sort((a, b) => sign * compareValues(a.value, b.value));

    const result: Scalar[] = values.map(() => null);
    const n = ranked.length;
    let start = 0;
    let dense = 0;
    while (start < n) {
        // One group of tied values: ranked[start .. end - 1]
        let end = start + 1;
        while (end < n && compareValues(ranked[end].value, ranked[start].value) === 0) end++;
        dense++;
        for (let i = start; i < end; i++) {
            const at = ranked[i].index;
            switch (kind) {
                case 'competition':
                    result[at] = start + 1;
                    break;
                case 'modified':
                    result[at] = end;
                    break;
                case 'dense':
                    result[at] = dense;
                    break;
                case 'unique':
                    result[at] = i + 1;
                    break;
                case 'percentile':
                    result[at] = n === 1 ? 1 : (end - 1) / (n - 1);
                    break;
            }
        }
        start = end;
    }
    return result;
}

// ---------------------------------------------------------------------------------------
// Scalar functions on top of a table calc
// ---------------------------------------------------------------------------------------

const isNumber = (value: Scalar): value is number => typeof value === 'number';

// A number function: NULL in, NULL out, and NaN or Infinity become NULL
function numeric(fn: (...args: number[]) => number) {
    return (args: Scalar[]): Scalar => {
        if (!args.every(isNumber)) return null;
        const result = fn(...args);
        return Number.isFinite(result) ? result : null;
    };
}

// Half away from zero, like Tableau and DuckDB
function round(x: number, decimals = 0): number {
    const factor = 10 ** Math.trunc(decimals);
    return (Math.sign(x) * Math.round(Math.abs(x) * factor)) / factor;
}

function text(fn: (value: string, ...rest: Scalar[]) => Scalar) {
    return ([value, ...rest]: Scalar[]): Scalar =>
        typeof value === 'string' && rest.every((arg) => arg !== null) ? fn(value, ...rest) : null;
}

export const scalarFunctions: Record<string, (args: Scalar[]) => Scalar> = {
    // Number
    ABS: numeric(Math.abs),
    ACOS: numeric((x) => (x >= -1 && x <= 1 ? Math.acos(x) : NaN)),
    ASIN: numeric((x) => (x >= -1 && x <= 1 ? Math.asin(x) : NaN)),
    ATAN: numeric(Math.atan),
    ATAN2: numeric(Math.atan2),
    CEILING: numeric(Math.ceil),
    COS: numeric(Math.cos),
    COT: numeric((x) => 1 / Math.tan(x)),
    DEGREES: numeric((x) => (x * 180) / Math.PI),
    DIV: numeric((a, b) => (b === 0 ? NaN : Math.trunc(a / b))),
    EXP: numeric(Math.exp),
    FLOOR: numeric(Math.floor),
    LN: numeric((x) => (x > 0 ? Math.log(x) : NaN)),
    LOG: (args) =>
        args.length > 1
            ? numeric((x, base) => (x > 0 && base > 0 ? Math.log(x) / Math.log(base) : NaN))(args)
            : numeric((x) => (x > 0 ? Math.log10(x) : NaN))(args),
    PI: () => Math.PI,
    POWER: numeric((x, power) => x ** power),
    RADIANS: numeric((x) => (x * Math.PI) / 180),
    ROUND: (args) => numeric(round)(args.length > 1 ? args : [args[0], 0]),
    SIGN: numeric(Math.sign),
    SIN: numeric(Math.sin),
    SQRT: numeric((x) => (x >= 0 ? Math.sqrt(x) : NaN)),
    SQUARE: numeric((x) => x * x),
    TAN: numeric(Math.tan),
    ZN: ([x]) => x ?? 0,

    // Logical
    IFNULL: ([x, fallback]) => x ?? fallback,
    ISNULL: ([x]) => x === null,
    IIF: ([test, then, otherwise, unknown]) =>
        test === true ? then : test === false ? otherwise : (unknown ?? null),
    // MIN and MAX of two values. NULL when either is NULL, like src/calc/sql.
    MIN: ([a, b]) => (a === null || b === null ? null : compareValues(a, b) <= 0 ? a : b),
    MAX: ([a, b]) => (a === null || b === null ? null : compareValues(a, b) >= 0 ? a : b),

    // Conversion
    FLOAT: ([x]) => (typeof x === 'number' ? x : typeof x === 'string' ? toNumber(x) : null),
    INT: ([x]) => {
        const value = typeof x === 'number' ? x : typeof x === 'string' ? toNumber(x) : null;
        return value === null ? null : Math.trunc(value);
    },
    STR: ([x]) => (x === null ? null : String(x)),

    // String
    LEN: text((value) => [...value].length),
    UPPER: text((value) => value.toUpperCase()),
    LOWER: text((value) => value.toLowerCase()),
    TRIM: text((value) => value.trim()),
    LTRIM: text((value) => value.trimStart()),
    RTRIM: text((value) => value.trimEnd()),
    CONTAINS: text((value, sub) => value.includes(String(sub))),
    STARTSWITH: text((value, sub) => value.startsWith(String(sub))),
    ENDSWITH: text((value, sub) => value.endsWith(String(sub))),
    LEFT: text((value, count) => [...value].slice(0, Math.max(0, Number(count))).join('')),
    RIGHT: text((value, count) =>
        Number(count) <= 0 ? '' : [...value].slice(-Number(count)).join(''),
    ),
};

function toNumber(value: string): number | null {
    const number = Number(value.trim());
    return value.trim() === '' || !Number.isFinite(number) ? null : number;
}
