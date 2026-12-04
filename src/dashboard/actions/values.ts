// Small pure helpers over mark values: comparing dimension references, distinct tuples,
// date parts and aggregating a field over several marks.
import type { Aggregation, DateOption, DatePart, FieldId, Scalar } from '../../spec/index.ts';

export interface DimRefLike {
    field: FieldId;
    date?: DateOption;
}

// The same field cut the same way. No date option and "exact" are the same thing.
export function sameDate(a: DateOption | undefined, b: DateOption | undefined): boolean {
    const exact = (d: DateOption | undefined) => !d || d.mode === 'exact';
    if (exact(a) || exact(b)) return exact(a) && exact(b);
    if (a!.mode === 'part' && b!.mode === 'part') return a!.part === b!.part;
    if (a!.mode === 'trunc' && b!.mode === 'trunc') return a!.level === b!.level;
    return false;
}

export function sameRef(a: DimRefLike, b: DimRefLike): boolean {
    return a.field === b.field && sameDate(a.date, b.date);
}

// One text key per tuple, so equal tuples dedupe and look up fast. Null and the string
// "null" stay apart.
export function tupleKey(values: readonly Scalar[]): string {
    return JSON.stringify(values);
}

export function distinctTuples(tuples: Scalar[][]): Scalar[][] {
    const seen = new Map<string, Scalar[]>();
    for (const tuple of tuples) seen.set(tupleKey(tuple), tuple);
    return [...seen.values()];
}

// Sorted, so a filter written from the same marks in another order is the same filter
export function sortedTuples(tuples: Scalar[][]): Scalar[][] {
    return distinctTuples(tuples).sort((a, b) => {
        const ka = tupleKey(a);
        const kb = tupleKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

// ---------------------------------------------------------------------------------------
// Date parts, the way the compiler's DATEPART works (week starts on Sunday, weekday 1 is
// Sunday, week 1 holds January 1st). Values are ISO strings, or already a part number.
// ---------------------------------------------------------------------------------------

function parseIso(value: string): Date | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value);
    if (!match) return undefined;
    const [, y, mo, d, h = '0', mi = '0', s = '0'] = match;
    return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
}

function dayOfYear(date: Date): number {
    const start = Date.UTC(date.getUTCFullYear(), 0, 1);
    return Math.floor((date.getTime() - start) / 86_400_000) + 1;
}

export function datePartOf(value: Scalar, date: DateOption | undefined, part: DatePart) {
    if (value === null) return null;
    // A part column already holds the number; only the same part can be compared
    if (date?.mode === 'part') return date.part === part ? value : undefined;
    if (typeof value !== 'string') return undefined;
    const d = parseIso(value);
    if (!d) return undefined;
    switch (part) {
        case 'year':
            return d.getUTCFullYear();
        case 'quarter':
            return Math.floor(d.getUTCMonth() / 3) + 1;
        case 'month':
            return d.getUTCMonth() + 1;
        case 'day':
            return d.getUTCDate();
        case 'weekday':
            return d.getUTCDay() + 1;
        case 'week': {
            const januaryFirst = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)).getUTCDay();
            return Math.floor((dayOfYear(d) - 1 + januaryFirst) / 7) + 1;
        }
        case 'hour':
            return d.getUTCHours();
        case 'minute':
            return d.getUTCMinutes();
        case 'second':
            return d.getUTCSeconds();
    }
}

// ---------------------------------------------------------------------------------------
// Aggregating a field over the selected marks (parameter actions)
// ---------------------------------------------------------------------------------------

function variance(numbers: number[], sample: boolean): number | null {
    const n = numbers.length;
    if (n < (sample ? 2 : 1)) return null;
    const mean = numbers.reduce((s, x) => s + x, 0) / n;
    const squares = numbers.reduce((s, x) => s + (x - mean) ** 2, 0);
    return squares / (sample ? n - 1 : n);
}

// Undefined when the aggregation doesn't fit the values (a sum of text, ATTR of two values)
export function aggregateValues(values: Scalar[], aggregation: Aggregation): Scalar | undefined {
    const present = values.filter((v) => v !== null);
    const numbers = present.filter((v): v is number => typeof v === 'number');
    const allNumbers = numbers.length === present.length;
    const compare = (a: Scalar, b: Scalar) =>
        typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1;

    switch (aggregation) {
        case 'count':
            return present.length;
        case 'countd':
            return new Set(present.map((v) => tupleKey([v]))).size;
        case 'min':
            return present.length ? [...present].sort(compare)[0] : null;
        case 'max':
            return present.length ? [...present].sort(compare)[present.length - 1] : null;
        case 'attr': {
            const distinct = distinctTuples(values.map((v) => [v]));
            return distinct.length === 1 ? distinct[0][0] : undefined;
        }
        case 'agg':
            return values.length === 1 ? values[0] : undefined;
    }

    if (!allNumbers) return undefined;
    if (numbers.length === 0) return null;
    switch (aggregation) {
        case 'sum':
            return numbers.reduce((s, x) => s + x, 0);
        case 'avg':
            return numbers.reduce((s, x) => s + x, 0) / numbers.length;
        case 'median': {
            const sorted = [...numbers].sort((a, b) => a - b);
            const mid = sorted.length >> 1;
            return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        }
        case 'var':
            return variance(numbers, true);
        case 'varp':
            return variance(numbers, false);
        case 'stdev': {
            const v = variance(numbers, true);
            return v === null ? null : Math.sqrt(v);
        }
        case 'stdevp': {
            const v = variance(numbers, false);
            return v === null ? null : Math.sqrt(v);
        }
    }
}
