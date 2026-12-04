// Relative date filters: previous / this / next unit, last N, next N and unit to date.
// The range is worked out here, in JS, from the anchor (today unless the filter says
// otherwise). The SQL then only compares against two fixed dates, so a query is easy to
// read and the same "now" always gives the same answer.
import type { DateTrunc } from '../../spec/index.ts';

type Mode = 'previous' | 'this' | 'next' | 'lastN' | 'nextN' | 'toDate';

const subDay: DateTrunc[] = ['hour', 'minute', 'second'];

export function isSubDay(unit: DateTrunc) {
    return subDay.includes(unit);
}

// "2024-03-06" or "2024-03-06T13:05:00" as a UTC moment. Undefined when it isn't ISO.
export function parseIso(text: string): Date | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
    if (!match) return undefined;
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
    const date = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
    return Number.isNaN(date.getTime()) ? undefined : date;
}

// The start of the unit that holds `date`. Weeks start on the data source's first day.
export function truncate(date: Date, unit: DateTrunc, weekStart: 'sunday' | 'monday'): Date {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    switch (unit) {
        case 'year':
            return new Date(Date.UTC(year, 0, 1));
        case 'quarter':
            return new Date(Date.UTC(year, month - (month % 3), 1));
        case 'month':
            return new Date(Date.UTC(year, month, 1));
        case 'week': {
            // Days since the first day of the week
            const back = weekStart === 'sunday' ? date.getUTCDay() : (date.getUTCDay() + 6) % 7;
            return new Date(Date.UTC(year, month, day - back));
        }
        case 'day':
            return new Date(Date.UTC(year, month, day));
        case 'hour':
            return new Date(Date.UTC(year, month, day, date.getUTCHours()));
        case 'minute':
            return new Date(Date.UTC(year, month, day, date.getUTCHours(), date.getUTCMinutes()));
        case 'second':
            return new Date(Math.floor(date.getTime() / 1000) * 1000);
    }
}

// `date` moved by `count` units. Only called on truncated dates, so months never overflow.
export function addUnits(date: Date, unit: DateTrunc, count: number): Date {
    const moved = new Date(date.getTime());
    switch (unit) {
        case 'year':
            moved.setUTCFullYear(moved.getUTCFullYear() + count);
            break;
        case 'quarter':
            moved.setUTCMonth(moved.getUTCMonth() + 3 * count);
            break;
        case 'month':
            moved.setUTCMonth(moved.getUTCMonth() + count);
            break;
        case 'week':
            moved.setUTCDate(moved.getUTCDate() + 7 * count);
            break;
        case 'day':
            moved.setUTCDate(moved.getUTCDate() + count);
            break;
        case 'hour':
            moved.setUTCHours(moved.getUTCHours() + count);
            break;
        case 'minute':
            moved.setUTCMinutes(moved.getUTCMinutes() + count);
            break;
        case 'second':
            moved.setUTCSeconds(moved.getUTCSeconds() + count);
            break;
    }
    return moved;
}

// Dates as "2024-03-06", or "2024-03-06T13:05:00" when the time matters
export function formatIso(date: Date, withTime: boolean): string {
    const iso = date.toISOString();
    return withTime ? iso.slice(0, 19) : iso.slice(0, 10);
}

// The range a relative date filter keeps. "Last 3 months" and "next 3 months" both include
// the current month, like Tableau. "To date" runs up to and including the anchor's day
// (or second, for hours, minutes and seconds).
export function relativeDateRange(
    unit: DateTrunc,
    mode: Mode,
    n: number,
    anchor: Date,
    weekStart: 'sunday' | 'monday',
): { start: Date; end: Date } {
    const current = truncate(anchor, unit, weekStart);
    switch (mode) {
        case 'previous':
            return { start: addUnits(current, unit, -1), end: current };
        case 'this':
            return { start: current, end: addUnits(current, unit, 1) };
        case 'next':
            return { start: addUnits(current, unit, 1), end: addUnits(current, unit, 2) };
        case 'lastN':
            return { start: addUnits(current, unit, 1 - n), end: addUnits(current, unit, 1) };
        case 'nextN':
            return { start: current, end: addUnits(current, unit, n) };
        case 'toDate': {
            const step = isSubDay(unit) ? 'second' : 'day';
            return { start: current, end: addUnits(truncate(anchor, step, weekStart), step, 1) };
        }
    }
}
