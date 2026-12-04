// Bins (calculations.md §8): equal-width buckets of a numeric field, a discrete dimension.
// Bucket k holds origin + k·size <= x < origin + (k+1)·size and is labeled by its lower bound:
//
//   FLOOR((x - origin) / size) * size + origin
//
// Bins are anchored at 0 (origin 0), so −1 with size 10 is in bin −10 and NULL stays NULL.
import type { BinField, Parameter } from '../../spec/index.ts';
import { resolveNumber, type Resolved } from './parameters.ts';

function numberSql(value: number): string {
    if (!Number.isFinite(value)) throw new Error(`Can't use ${value} in a query`);
    return String(value);
}

// The bin of `x` (an SQL expression) for a resolved size
export function binSql(x: string, size: number, origin = 0): string {
    const step = numberSql(size);
    if (origin === 0) return `FLOOR(${x} / ${step}) * ${step}`;
    const from = numberSql(origin);
    return `FLOOR((${x} - ${from}) / ${step}) * ${step} + ${from}`;
}

// The bin size: a number or the current value of a parameter. It must be above zero.
export function binSize(field: BinField, parameters: Parameter[]): Resolved<number> {
    const size = resolveNumber(field.size, parameters);
    if (!size.ok) return { ok: false, error: `Bin "${field.name}": ${size.error}` };
    if (!(size.value > 0)) {
        return {
            ok: false,
            error: `Bin "${field.name}" needs a size above 0 (it is ${size.value})`,
        };
    }
    return size;
}

// Which bin a value falls in, in JS. Same rule as binSql, for tests and the bins dialog.
export function binOf(value: number | null, size: number, origin = 0): number | null {
    if (value === null) return null;
    return Math.floor((value - origin) / size) * size + origin;
}

// A suggested size for a field with values from min to max over n rows. The bin count
// follows calculations.md §8 (3 + log2(n)·ln(n), unverified), and the size is rounded up to
// 1, 2 or 5 times a power of ten so bin labels read well.
export function suggestBinSize(min: number, max: number, n: number): number {
    const range = max - min;
    if (!Number.isFinite(range) || range <= 0 || n < 2) return 1;
    const count = 3 + Math.log2(n) * Math.log(n);
    return niceStep(range / count);
}

export function niceStep(raw: number): number {
    if (!(raw > 0)) return 1;
    const power = 10 ** Math.floor(Math.log10(raw));
    const fraction = raw / power;
    const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
    return Number((nice * power).toPrecision(12));
}
