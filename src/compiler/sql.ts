// Small SQL building blocks for DuckDB. Every identifier is quoted and every value goes
// through literal(), so nothing from a (possibly crafted) workbook lands in SQL as is
// (architecture.md risk R7).
import type { Aggregation, DataType, DatePart, DateTrunc, Scalar } from '../spec/index.ts';

export class SqlError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SqlError';
    }
}

// "my ""quoted"" name"
export function quoteId(name: string): string {
    return `"${name.replaceAll('"', '""')}"`;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

// A value as a SQL literal. Pass the data type for dates, so '2024-02-29' becomes a DATE.
export function literal(value: Scalar, dataType?: DataType): string {
    if (value === null) return 'NULL';
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new SqlError(`Can't use ${value} in a query`);
        return String(value);
    }

    // Dates are checked against the ISO shape, so the quotes can never be broken out of
    if (dataType === 'date') {
        if (!isoDate.test(value)) throw new SqlError(`"${value}" is not a date (yyyy-mm-dd)`);
        return `DATE '${value}'`;
    }
    if (dataType === 'datetime') {
        if (!isoDateTime.test(value)) throw new SqlError(`"${value}" is not a date and time`);
        return `TIMESTAMP '${value.replace('T', ' ')}'`;
    }
    return `'${value.replaceAll("'", "''")}'`;
}

// A date part as a number, like Tableau's DATEPART. Weeks and weekdays depend on the
// first day of the week: week 1 is the week that holds January 1st, weekday 1 is the
// first day of the week.
export function datePartSql(part: DatePart, expr: string, weekStart: 'sunday' | 'monday') {
    // Days since the start of the week: 0 = the week's first day
    const dayOfWeek = weekStart === 'sunday' ? `dayofweek(${expr})` : `(isodow(${expr}) - 1)`;

    switch (part) {
        case 'weekday':
            return `(${dayOfWeek} + 1)`;
        case 'week': {
            const januaryFirst = `date_trunc('year', ${expr})`;
            const offset =
                weekStart === 'sunday'
                    ? `dayofweek(${januaryFirst})`
                    : `(isodow(${januaryFirst}) - 1)`;
            return `((dayofyear(${expr}) - 1 + ${offset}) // 7 + 1)`;
        }
        default:
            return `${part}(${expr})`;
    }
}

// A date cut down to the start of its year, month, ... like Tableau's DATETRUNC.
// Truncating a date (not a datetime) to a day or longer gives a DATE back.
export function dateTruncSql(
    level: DateTrunc,
    expr: string,
    dataType: DataType,
    weekStart: 'sunday' | 'monday',
) {
    let sql = `date_trunc('${level}', ${expr})`;
    // DuckDB weeks start on Monday. Shift by a day to start them on Sunday.
    if (level === 'week' && weekStart === 'sunday') {
        sql = `(date_trunc('week', ${expr} + INTERVAL 1 DAY) - INTERVAL 1 DAY)`;
    }

    const dayOrLonger = !['hour', 'minute', 'second'].includes(level);
    if (dataType === 'date' && dayOrLonger) return `CAST(${sql} AS DATE)`;
    return sql;
}

// Tableau semantics: every aggregate skips nulls, and an aggregate over only nulls is null.
// DuckDB's aggregates already behave that way.
export function aggregateSql(
    aggregation: Exclude<Aggregation, 'agg'>,
    expr: string,
    dataType: DataType,
): string {
    switch (aggregation) {
        // DuckDB sums integers into a 128-bit HUGEINT, which Arrow hands over as a decimal.
        // A BIGINT is plenty and reads back as a plain integer.
        case 'sum':
            return dataType === 'integer' ? `CAST(SUM(${expr}) AS BIGINT)` : `SUM(${expr})`;
        case 'avg':
            return `AVG(${expr})`;
        case 'median':
            return `MEDIAN(${expr})`;
        case 'count':
            return `COUNT(${expr})`;
        case 'countd':
            return `COUNT(DISTINCT ${expr})`;
        case 'min':
            return `MIN(${expr})`;
        case 'max':
            return `MAX(${expr})`;
        // The single value, or null when the group has several (shown as * by the renderer)
        case 'attr':
            return `CASE WHEN MIN(${expr}) IS NOT DISTINCT FROM MAX(${expr}) THEN MIN(${expr}) END`;
        case 'stdev':
            return `STDDEV_SAMP(${expr})`;
        case 'stdevp':
            return `STDDEV_POP(${expr})`;
        case 'var':
            return `VAR_SAMP(${expr})`;
        case 'varp':
            return `VAR_POP(${expr})`;
    }
}

// Which aggregations make sense for a data type. Text, booleans and dates can be counted
// and compared, numbers can do everything. 'agg' belongs to calcs only.
export function aggregationFits(aggregation: Aggregation, dataType: DataType): boolean {
    if (aggregation === 'agg') return false;
    if (dataType === 'integer' || dataType === 'float') return true;
    return ['count', 'countd', 'min', 'max', 'attr'].includes(aggregation);
}

// The type of the values an aggregate returns
export function aggregateType(aggregation: Aggregation, dataType: DataType): DataType {
    switch (aggregation) {
        case 'count':
        case 'countd':
            return 'integer';
        case 'avg':
        case 'median':
        case 'stdev':
        case 'stdevp':
        case 'var':
        case 'varp':
            return 'float';
        default:
            return dataType;
    }
}
