// Time along a forecast's axis: the step from one period to the next, the season length a
// date level implies, and a season length found in the values when the level has none.
import type { DateTrunc } from '../../../spec/index.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Periods in a year (or day, hour, minute) at each date level. A year has no season.
export const seasonOfLevel: Record<DateTrunc, number> = {
    year: 1,
    quarter: 4,
    month: 12,
    week: 52,
    day: 7,
    hour: 24,
    minute: 60,
    second: 60,
};

// ms + n periods at a level, in UTC (the engine's dates are UTC midnight)
export function addPeriods(ms: number, level: DateTrunc, n: number): number {
    const date = new Date(ms);
    switch (level) {
        case 'year':
            return Date.UTC(date.getUTCFullYear() + n, date.getUTCMonth(), date.getUTCDate());
        case 'quarter':
            return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 3 * n, date.getUTCDate());
        case 'month':
            return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + n, date.getUTCDate());
        case 'week':
            return ms + 7 * n * DAY;
        case 'day':
            return ms + n * DAY;
        case 'hour':
            return ms + n * HOUR;
        case 'minute':
            return ms + n * MINUTE;
        case 'second':
            return ms + n * SECOND;
    }
}

// Whole periods from a to b (b after a), rounded to the nearest
export function periodsBetween(a: number, b: number, level: DateTrunc): number {
    const from = new Date(a);
    const to = new Date(b);
    const months = () =>
        (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
    switch (level) {
        case 'year':
            return to.getUTCFullYear() - from.getUTCFullYear();
        case 'quarter':
            return Math.round(months() / 3);
        case 'month':
            return months();
        case 'week':
            return Math.round((b - a) / (7 * DAY));
        case 'day':
            return Math.round((b - a) / DAY);
        case 'hour':
            return Math.round((b - a) / HOUR);
        case 'minute':
            return Math.round((b - a) / MINUTE);
        case 'second':
            return Math.round((b - a) / SECOND);
    }
}

// An ISO date written the way `like` is: '2024-01-01', '2024-01-01T00:00:00', ...
export function formatLike(like: string, ms: number): string {
    const iso = new Date(ms).toISOString();
    if (like.length <= 10) return iso.slice(0, 10);
    const separator = like[10];
    const zone = like.endsWith('Z') ? 'Z' : '';
    const body = iso.slice(0, like.length - zone.length);
    return `${body.slice(0, 10)}${separator}${body.slice(11)}${zone}`;
}

// The lag in 2..n/2 with the strongest autocorrelation, when it is a peak and clears the
// ±2/√n band; 1 (no season) otherwise
export function detectSeason(values: readonly number[]): number {
    const n = values.length;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0);
    if (n < 8 || variance === 0) return 1;
    const acf = (lag: number) => {
        let total = 0;
        for (let t = lag; t < n; t++) total += (values[t] - mean) * (values[t - lag] - mean);
        return total / variance;
    };
    const top = Math.floor(n / 2);
    const r = Array.from({ length: top + 2 }, (_, lag) => (lag === 0 ? 1 : acf(lag)));
    let best = 1;
    let bestValue = 2 / Math.sqrt(n);
    for (let lag = 2; lag <= top; lag++) {
        const peak = r[lag] > r[lag - 1] && r[lag] >= r[lag + 1];
        if (peak && r[lag] > bestValue) {
            best = lag;
            bestValue = r[lag];
        }
    }
    return best;
}
