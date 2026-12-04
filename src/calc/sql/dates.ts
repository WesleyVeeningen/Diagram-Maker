// Date functions in DuckDB SQL with Tableau's meaning (calculations.md §1.4,
// architecture.md §7.2). Every helper takes SQL for its inputs and may repeat it, so callers
// pass plain expressions, not subqueries.
import type { Level } from '../checker.ts';
import { CalcSqlError, guard } from './quote.ts';

export type WeekStart = 'sunday' | 'monday';
export type DateType = 'date' | 'datetime';

// The words DATEPART, DATETRUNC, DATEADD, DATEDIFF and DATENAME take (functions.ts DATE_PARTS)
export type DatePartWord =
    | 'year'
    | 'quarter'
    | 'month'
    | 'dayofyear'
    | 'day'
    | 'weekday'
    | 'week'
    | 'hour'
    | 'minute'
    | 'second'
    | 'iso-year'
    | 'iso-quarter'
    | 'iso-week'
    | 'iso-weekday';

// Days since the start of the week: 0 is the week's first day
function dayOfWeek(d: string, weekStart: WeekStart) {
    return weekStart === 'sunday' ? `dayofweek(${d})` : `(isodow(${d}) - 1)`;
}

// The first day of d's week, as a TIMESTAMP at midnight. DuckDB weeks start on Monday;
// shifting by a day makes them start on Sunday.
function weekStartOf(d: string, weekStart: WeekStart) {
    if (weekStart === 'monday') return `date_trunc('week', ${d})`;
    return `(date_trunc('week', ${d} + INTERVAL 1 DAY) - INTERVAL 1 DAY)`;
}

// ISO 8601 quarter: weeks 1-13 are Q1, 14-26 Q2, 27-39 Q3, the rest (up to 53) Q4
function isoQuarter(d: string) {
    return `least((weekofyear(${d}) - 1) // 13 + 1, 4)`;
}

// Monday of ISO week 1, which is the week that holds January 4th
function isoYearStart(d: string) {
    return `date_trunc('week', make_date(CAST(isoyear(${d}) AS INTEGER), 1, 4))`;
}

// DATEPART: the part as an integer. Week 1 is the week that holds January 1st, and weekday
// 1 is the first day of the week, both by the week start.
export function datePartSql(part: DatePartWord, d: string, weekStart: WeekStart): string {
    switch (part) {
        case 'year':
        case 'quarter':
        case 'month':
        case 'day':
        case 'hour':
        case 'minute':
        case 'second':
            return `date_part('${part}', ${d})`;
        case 'dayofyear':
            return `dayofyear(${d})`;
        case 'weekday':
            return `(${dayOfWeek(d, weekStart)} + 1)`;
        case 'week': {
            const januaryFirst = `date_trunc('year', ${d})`;
            return `((dayofyear(${d}) - 1 + ${dayOfWeek(januaryFirst, weekStart)}) // 7 + 1)`;
        }
        case 'iso-year':
            return `isoyear(${d})`;
        case 'iso-quarter':
            return isoQuarter(d);
        case 'iso-week':
            return `weekofyear(${d})`;
        case 'iso-weekday':
            return `isodow(${d})`;
    }
}

// DATENAME: month and weekday by name, every other part as its number in text
export function dateNameSql(part: DatePartWord, d: string, weekStart: WeekStart): string {
    if (part === 'month') return `monthname(${d})`;
    if (part === 'weekday' || part === 'iso-weekday') return `dayname(${d})`;
    return `CAST(${datePartSql(part, d, weekStart)} AS VARCHAR)`;
}

// DATETRUNC: the start of the part that holds d. A date stays a DATE.
export function dateTruncSql(
    part: DatePartWord,
    d: string,
    type: DateType,
    weekStart: WeekStart,
): string {
    let sql: string;
    switch (part) {
        case 'year':
        case 'quarter':
        case 'month':
        case 'day':
        case 'hour':
        case 'minute':
        case 'second':
            sql = `date_trunc('${part}', ${d})`;
            break;
        case 'dayofyear':
        case 'weekday':
        case 'iso-weekday':
            sql = `date_trunc('day', ${d})`;
            break;
        case 'week':
            sql = weekStartOf(d, weekStart);
            break;
        case 'iso-week':
            sql = weekStartOf(d, 'monday');
            break;
        case 'iso-year':
            sql = isoYearStart(d);
            break;
        case 'iso-quarter':
            sql = `(${isoYearStart(d)} + to_days(CAST((${isoQuarter(d)} - 1) * 91 AS INTEGER)))`;
            break;
    }
    return type === 'date' ? `CAST(${sql} AS DATE)` : sql;
}

// DATEADD: n whole parts later. Month ends clamp (Jan 31 + 1 month = Feb 29 in 2024).
// An out-of-range result is NULL instead of failing the whole query (guard()).
export function dateAddSql(
    part: DatePartWord,
    n: string,
    d: string,
    type: DateType,
    level: Level,
): string {
    let interval: string;
    switch (part) {
        case 'year':
        case 'iso-year':
            interval = `to_years(${n})`;
            break;
        case 'quarter':
        case 'iso-quarter':
            interval = `to_months(${n} * 3)`;
            break;
        case 'month':
            interval = `to_months(${n})`;
            break;
        case 'week':
        case 'iso-week':
            interval = `to_days(${n} * 7)`;
            break;
        case 'day':
        case 'dayofyear':
        case 'weekday':
        case 'iso-weekday':
            interval = `to_days(${n})`;
            break;
        case 'hour':
            interval = `to_hours(${n})`;
            break;
        case 'minute':
            interval = `to_minutes(${n})`;
            break;
        case 'second':
            interval = `to_seconds(${n})`;
            break;
    }
    const sql = guard(`${d} + ${interval}`, level);
    return type === 'date' ? `CAST(${sql} AS DATE)` : sql;
}

// DATEDIFF counts the part boundaries between start and end, not elapsed time:
// DATEDIFF('year', #2023-12-31#, #2024-01-01#) = 1. DuckDB's date_diff does that for most
// parts, but not for weeks, so weeks compare the starts of both weeks instead.
export function dateDiffSql(
    part: DatePartWord,
    start: string,
    end: string,
    weekStart: WeekStart,
): string {
    switch (part) {
        case 'year':
        case 'quarter':
        case 'month':
        case 'day':
        case 'hour':
        case 'minute':
        case 'second':
            return `date_diff('${part}', ${start}, ${end})`;
        case 'dayofyear':
        case 'weekday':
        case 'iso-weekday':
            return `date_diff('day', ${start}, ${end})`;
        case 'week':
        case 'iso-week': {
            const ws = part === 'week' ? weekStart : 'monday';
            return `(date_diff('day', ${weekStartOf(start, ws)}, ${weekStartOf(end, ws)}) // 7)`;
        }
        case 'iso-year':
            return `(isoyear(${end}) - isoyear(${start}))`;
        case 'iso-quarter': {
            const index = (d: string) => `(isoyear(${d}) * 4 + ${isoQuarter(d)})`;
            return `(${index(end)} - ${index(start)})`;
        }
    }
}

// d plus a number of days, which may be fractional (Tableau's date + number)
export function addDaysSql(
    d: string,
    days: string,
    type: DateType,
    wholeDays: boolean,
    level: Level,
): string {
    if (type === 'date' && wholeDays) return `(${d} + CAST(${days} AS INTEGER))`;
    const micros = `to_microseconds(CAST(round(${days} * 86400000000) AS BIGINT))`;
    const sql = guard(`CAST(${d} AS TIMESTAMP) + ${micros}`, level);
    return type === 'date' ? `CAST(${sql} AS DATE)` : sql;
}

// DATEPARSE formats are ICU patterns (dd.MM.yyyy); DuckDB's strptime wants %d.%m.%Y.
// Text in single quotes is literal, '' is a quote.
const icuTokens: Record<string, string> = {
    yyyy: '%Y',
    yyy: '%Y',
    yy: '%y',
    y: '%Y',
    MMMM: '%B',
    MMM: '%b',
    MM: '%m',
    M: '%-m',
    dd: '%d',
    d: '%-d',
    HH: '%H',
    H: '%-H',
    hh: '%I',
    h: '%-I',
    mm: '%M',
    m: '%-M',
    ss: '%S',
    s: '%-S',
    SSS: '%g',
    SSSSSS: '%f',
    a: '%p',
    EEEE: '%A',
    EEE: '%a',
    EE: '%a',
    E: '%a',
};

export function strptimeFormat(icu: string): string {
    let out = '';
    let i = 0;
    while (i < icu.length) {
        const char = icu[i];
        if (char === "'") {
            // '' is a quote; otherwise everything up to the next quote is literal
            if (icu[i + 1] === "'") {
                out += "'";
                i += 2;
                continue;
            }
            const close = icu.indexOf("'", i + 1);
            if (close === -1) throw new CalcSqlError('The date format has an unclosed quote');
            out += icu.slice(i + 1, close).replaceAll('%', '%%');
            i = close + 1;
            continue;
        }
        if (/[A-Za-z]/.test(char)) {
            let end = i;
            while (icu[end] === char) end++;
            const token = icu.slice(i, end);
            const mapped = icuTokens[token];
            if (!mapped)
                throw new CalcSqlError(`The date format symbol "${token}" isn't supported`);
            out += mapped;
            i = end;
            continue;
        }
        out += char === '%' ? '%%' : char;
        i++;
    }
    return out;
}
