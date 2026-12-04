// SQL for every function in the catalog (../functions.ts) except table calcs (#23).
// Tableau semantics win over DuckDB defaults (architecture.md §7.2, risk R8):
// - a function that would fail on one bad value (SQRT(-1), MAKEDATE(2024, 2, 30), CHAR of
//   a surrogate) gives NULL instead, so one row can't fail the whole view. Math functions
//   check their input; the rest go through try(), which DuckDB only allows without
//   aggregates inside, so an aggregate-level call does without it (guard() below)
// - whole-number arguments are truncated toward zero, not rounded like DuckDB's CAST does
// - MIN(a, b) and MAX(a, b) are NULL when either side is NULL (DuckDB's least() skips NULLs)
import type { CallExpr, Expr, Span } from '../ast.ts';
import type { CalcType, Level } from '../checker.ts';
import { DATE_PARTS } from '../functions.ts';
import {
    addDaysSql,
    dateAddSql,
    dateDiffSql,
    dateNameSql,
    datePartSql,
    dateTruncSql,
    strptimeFormat,
    type DatePartWord,
    type DateType,
    type WeekStart,
} from './dates.ts';
import { CalcSqlError, guard, stringLiteral } from './quote.ts';

// One compiled argument of a call
export interface SqlArg {
    sql: string;
    type: CalcType;
    level: Level;
    node: Expr;
}

export interface CallContext {
    node: CallExpr;
    args: SqlArg[];
    // The type and level the checker gave the call
    returns: CalcType;
    level: Level;
    weekStart: WeekStart;
}

// An error tied to part of the formula, so the editor can underline it
export class CalcSpanError extends CalcSqlError {
    span: Span;
    constructor(message: string, span: Span) {
        super(message);
        this.span = span;
    }
}

type Builder = (call: CallContext) => string;

// Tableau's day zero, for INT(date), FLOAT(date), DATE(number) and MAKETIME
const DAY_ZERO = "DATE '1899-12-30'";

function isWhole(arg: SqlArg) {
    return arg.type === 'integer';
}

// A number argument as a whole number, truncated toward zero. TRY_CAST, because a huge
// double would make the cast fail the query.
function whole(arg: SqlArg, sqlType: 'BIGINT' | 'INTEGER' = 'BIGINT') {
    if (isWhole(arg)) return sqlType === 'BIGINT' ? arg.sql : `TRY_CAST(${arg.sql} AS INTEGER)`;
    return `TRY_CAST(trunc(${arg.sql}) AS ${sqlType})`;
}

function dateType(arg: SqlArg): DateType {
    return arg.type === 'datetime' ? 'datetime' : 'date';
}

// NaN (POWER(-8, 1/3)) is NULL, like every other undefined result
function notNaN(sql: string) {
    return `nullif(${sql}, CAST('NaN' AS DOUBLE))`;
}

function call(name: string, ...args: SqlArg[]) {
    return `${name}(${args.map((arg) => arg.sql).join(', ')})`;
}

// A date part has to be written as text in the formula, because it changes the SQL
function datePartWord(arg: SqlArg): DatePartWord {
    if (arg.node.kind !== 'string') {
        throw new CalcSpanError("The date part must be written as text, like 'month'.", arg.node);
    }
    const word = arg.node.value.toLowerCase();
    if (!DATE_PARTS.includes(word)) {
        throw new CalcSpanError(`Unknown date part '${arg.node.value}'.`, arg.node);
    }
    return word as DatePartWord;
}

function weekStartArg(arg: SqlArg | undefined, fallback: WeekStart): WeekStart {
    if (!arg) return fallback;
    const word = arg.node.kind === 'string' ? arg.node.value.toLowerCase() : undefined;
    if (word === 'sunday' || word === 'monday') return word;
    throw new CalcSpanError("The week start must be 'sunday' or 'monday'.", arg.node);
}

// --- Regular expressions ---

// DuckDB reads patterns with RE2. A literal pattern is checked here, so a typo underlines
// the pattern instead of failing the query. RE2 has no lookaround and no backreferences.
function literalPattern(arg: SqlArg): string | undefined {
    if (arg.node.kind !== 'string') return undefined;
    const pattern = arg.node.value;
    if (/\(\?<?[=!]/.test(pattern)) {
        throw new CalcSpanError(
            'Lookahead and lookbehind are not supported in patterns.',
            arg.node,
        );
    }
    if (/\\[1-9]/.test(pattern)) {
        throw new CalcSpanError('Backreferences are not supported in patterns.', arg.node);
    }
    try {
        new RegExp(pattern, 'u');
    } catch {
        throw new CalcSpanError(`"${pattern}" is not a valid pattern.`, arg.node);
    }
    return pattern;
}

function groupCount(pattern: string) {
    return (new RegExp(`${pattern}|`, 'u').exec('')?.length ?? 1) - 1;
}

// A pattern that isn't a literal can only fail per row, so try() turns that into NULL
function regexp(sql: string, pattern: SqlArg) {
    return pattern.node.kind === 'string' ? sql : guard(sql, pattern.level);
}

function regexpExtract(s: SqlArg, pattern: SqlArg, group: number, groupNode: Expr) {
    const literal = literalPattern(pattern);
    if (literal !== undefined && groupCount(literal) < group) {
        const message =
            group === 1
                ? 'The pattern needs a group in parentheses to extract, like (\\d+).'
                : `The pattern has fewer than ${group} groups.`;
        throw new CalcSpanError(message, group === 1 ? pattern.node : groupNode);
    }
    // No match is NULL, not the empty string DuckDB gives
    return regexp(
        `CASE WHEN regexp_matches(${s.sql}, ${pattern.sql}) THEN regexp_extract(${s.sql}, ${pattern.sql}, ${group}) END`,
        pattern,
    );
}

// --- The table ---

const builders: Record<string, Builder> = {
    // Number
    ABS: ({ args: [x] }) => call('abs', x),
    ACOS: ({ args: [x] }) => `CASE WHEN ${x.sql} BETWEEN -1 AND 1 THEN ${call('acos', x)} END`,
    ASIN: ({ args: [x] }) => `CASE WHEN ${x.sql} BETWEEN -1 AND 1 THEN ${call('asin', x)} END`,
    ATAN: ({ args: [x] }) => call('atan', x),
    ATAN2: ({ args: [y, x] }) => call('atan2', y, x),
    CEILING: ({ args: [x] }) => (isWhole(x) ? x.sql : `TRY_CAST(ceil(${x.sql}) AS BIGINT)`),
    COS: ({ args: [x] }) => call('cos', x),
    // DuckDB's cot() fails at 0; 1 / tan is NULL there instead
    COT: ({ args: [x] }) => `(1 / NULLIF(${call('tan', x)}, 0))`,
    DEGREES: ({ args: [x] }) => call('degrees', x),
    // Whole part of the quotient, toward zero. DuckDB's // on integers truncates too.
    DIV: ({ args: [a, b] }) =>
        isWhole(a) && isWhole(b)
            ? `(${a.sql} // NULLIF(${b.sql}, 0))`
            : `TRY_CAST(trunc(${a.sql} / NULLIF(${b.sql}, 0)) AS BIGINT)`,
    EXP: ({ args: [x] }) => call('exp', x),
    FLOOR: ({ args: [x] }) => (isWhole(x) ? x.sql : `TRY_CAST(floor(${x.sql}) AS BIGINT)`),
    LN: ({ args: [x] }) => `CASE WHEN ${x.sql} > 0 THEN ${call('ln', x)} END`,
    LOG: ({ args: [x, base] }) =>
        base
            ? `CASE WHEN ${x.sql} > 0 AND ${base.sql} > 0 THEN ln(${x.sql}) / NULLIF(ln(${base.sql}), 0) END`
            : `CASE WHEN ${x.sql} > 0 THEN ${call('log10', x)} END`,
    PI: () => 'pi()',
    POWER: ({ args: [x, power] }) => notNaN(call('power', x, power)),
    RADIANS: ({ args: [x] }) => call('radians', x),
    // Half away from zero, like Tableau. DuckDB's round does the same.
    ROUND: ({ args: [x, decimals] }) =>
        decimals ? `round(${x.sql}, ${whole(decimals, 'INTEGER')})` : `round(${x.sql})`,
    SIGN: ({ args: [x] }) => `CAST(${call('sign', x)} AS INTEGER)`,
    SQRT: ({ args: [x] }) => `CASE WHEN ${x.sql} >= 0 THEN ${call('sqrt', x)} END`,
    SIN: ({ args: [x] }) => call('sin', x),
    SQUARE: ({ args: [x] }) =>
        isWhole(x) ? `(CAST(${x.sql} AS BIGINT) * ${x.sql})` : `(${x.sql} * ${x.sql})`,
    TAN: ({ args: [x] }) => call('tan', x),
    ZN: ({ args: [x] }) => `coalesce(${x.sql}, 0)`,

    // String
    ASCII: ({ args: [s] }) => call('ascii', s),
    // A Unicode scalar value: not 0, not a surrogate
    CHAR: ({ args: [code] }) => {
        const n = whole(code, 'INTEGER');
        return `CASE WHEN ${n} BETWEEN 1 AND 1114111 AND ${n} NOT BETWEEN 55296 AND 57343 THEN chr(${n}) END`;
    },
    CONTAINS: ({ args: [s, sub] }) => call('contains', s, sub),
    ENDSWITH: ({ args: [s, sub] }) => call('ends_with', s, sub),
    STARTSWITH: ({ args: [s, sub] }) => call('starts_with', s, sub),
    // 1-based position, 0 when not found. With a start, the search begins there but the
    // position still counts from the start of the string.
    FIND: ({ args: [s, sub, start] }) => {
        if (!start) return call('instr', s, sub);
        const from = `greatest(${whole(start)}, 1)`;
        const found = `instr(substring(${s.sql}, ${from}), ${sub.sql})`;
        return `CASE WHEN ${found} = 0 THEN 0 ELSE ${found} + ${from} - 1 END`;
    },
    // Position of the nth occurrence: the length of the first n pieces joined back up, + 1
    FINDNTH: ({ args: [s, sub, occurrence] }) => {
        const n = whole(occurrence);
        const pieces = `string_split(${s.sql}, ${sub.sql})`;
        return (
            `CASE WHEN ${s.sql} IS NULL OR ${sub.sql} IS NULL OR ${n} IS NULL THEN NULL ` +
            `WHEN ${n} < 1 OR ${sub.sql} = '' OR len(${pieces}) <= ${n} THEN 0 ` +
            `ELSE length(array_to_string(${pieces}[1:${n}], ${sub.sql})) + 1 END`
        );
    },
    LEFT: ({ args: [s, count] }) => `left(${s.sql}, greatest(${whole(count)}, 0))`,
    LEN: ({ args: [s] }) => call('length', s),
    LOWER: ({ args: [s] }) => call('lower', s),
    LTRIM: ({ args: [s] }) => call('ltrim', s),
    MID: ({ args: [s, start, length] }) => {
        const from = `greatest(${whole(start)}, 1)`;
        if (!length) return `substring(${s.sql}, ${from})`;
        return `substring(${s.sql}, ${from}, greatest(${whole(length)}, 0))`;
    },
    // Upper case after anything that isn't a letter or digit, lower case elsewhere
    PROPER: ({ args: [s] }) => {
        const i = '__calc_i';
        const char = (at: string) => `substring(${s.sql}, ${at}, 1)`;
        const startsWord = `${i} = 1 OR NOT regexp_matches(${char(`${i} - 1`)}, '[\\pL\\pN]')`;
        const each = `CASE WHEN ${startsWord} THEN upper(${char(i)}) ELSE lower(${char(i)}) END`;
        return (
            `CASE WHEN ${s.sql} IS NULL THEN NULL ELSE ` +
            `array_to_string(list_transform(range(1, length(${s.sql}) + 1), lambda ${i}: ${each}), '') END`
        );
    },
    REPLACE: ({ args: [s, sub, replacement] }) => call('replace', s, sub, replacement),
    RIGHT: ({ args: [s, count] }) => `right(${s.sql}, greatest(${whole(count)}, 0))`,
    RTRIM: ({ args: [s] }) => call('rtrim', s),
    SPACE: ({ args: [count], level }) => guard(`repeat(' ', greatest(${whole(count)}, 0))`, level),
    // DuckDB's split_part already counts negative tokens from the end and gives '' when
    // the token is out of range
    SPLIT: ({ args: [s, delimiter, token] }) =>
        `split_part(${s.sql}, ${delimiter.sql}, ${whole(token)})`,
    TRIM: ({ args: [s] }) => call('trim', s),
    UPPER: ({ args: [s] }) => call('upper', s),
    REGEXP_EXTRACT: ({ args: [s, pattern], node }) => regexpExtract(s, pattern, 1, node),
    REGEXP_EXTRACT_NTH: ({ args: [s, pattern, index] }) => {
        const n = index.node;
        if (n.kind !== 'number' || !n.isInteger || n.value < 0) {
            throw new CalcSpanError('The group number must be a whole number, like 2.', n);
        }
        return regexpExtract(s, pattern, n.value, n);
    },
    REGEXP_MATCH: ({ args: [s, pattern] }) => {
        literalPattern(pattern);
        return regexp(call('regexp_matches', s, pattern), pattern);
    },
    REGEXP_REPLACE: ({ args: [s, pattern, replacement] }) => {
        literalPattern(pattern);
        return regexp(`regexp_replace(${s.sql}, ${pattern.sql}, ${replacement.sql}, 'g')`, pattern);
    },

    // Date
    DATEADD: ({ args: [part, interval, date], level }) =>
        dateAddSql(datePartWord(part), whole(interval, 'INTEGER'), date.sql, dateType(date), level),
    DATEDIFF: ({ args: [part, start, end, weekStart], weekStart: fallback }) => {
        // Mixed date and datetime: compare both as timestamps
        const mixed = dateType(start) !== dateType(end);
        const read = (arg: SqlArg) => (mixed ? `CAST(${arg.sql} AS TIMESTAMP)` : arg.sql);
        return dateDiffSql(
            datePartWord(part),
            read(start),
            read(end),
            weekStartArg(weekStart, fallback),
        );
    },
    DATENAME: ({ args: [part, date, weekStart], weekStart: fallback }) =>
        dateNameSql(datePartWord(part), date.sql, weekStartArg(weekStart, fallback)),
    DATEPARSE: ({ args: [format, s] }) => {
        if (format.node.kind !== 'string') {
            throw new CalcSpanError(
                "The date format must be written as text, like 'dd.MM.yyyy'.",
                format.node,
            );
        }
        let pattern: string;
        try {
            pattern = strptimeFormat(format.node.value);
        } catch (error) {
            throw new CalcSpanError((error as Error).message, format.node);
        }
        return `try_strptime(${s.sql}, ${stringLiteral(pattern)})`;
    },
    DATEPART: ({ args: [part, date, weekStart], weekStart: fallback }) =>
        datePartSql(datePartWord(part), date.sql, weekStartArg(weekStart, fallback)),
    DATETRUNC: ({ args: [part, date, weekStart], weekStart: fallback }) =>
        dateTruncSql(
            datePartWord(part),
            date.sql,
            dateType(date),
            weekStartArg(weekStart, fallback),
        ),
    DAY: ({ args: [date], weekStart }) => datePartSql('day', date.sql, weekStart),
    ISDATE: ({ args: [s] }) =>
        `CASE WHEN ${s.sql} IS NULL THEN NULL ELSE TRY_CAST(${s.sql} AS DATE) IS NOT NULL END`,
    MAKEDATE: ({ args: [year, month, day], level }) =>
        guard(`make_date(${whole(year)}, ${whole(month)}, ${whole(day)})`, level),
    // The date of the first argument at the time of day of the second
    MAKEDATETIME: ({ args: [date, time] }) => {
        const t = `CAST(${time.sql} AS TIMESTAMP)`;
        return `(CAST(CAST(${date.sql} AS DATE) AS TIMESTAMP) + (${t} - date_trunc('day', ${t})))`;
    },
    // A time is a datetime on Tableau's day zero
    MAKETIME: ({ args: [hour, minute, second], level }) =>
        guard(
            `make_timestamp(1899, 12, 30, ${whole(hour)}, ${whole(minute)}, CAST(${second.sql} AS DOUBLE))`,
            level,
        ),
    MONTH: ({ args: [date], weekStart }) => datePartSql('month', date.sql, weekStart),
    // get_current_timestamp() is UTC and works without the ICU extension, unlike now()
    NOW: () => 'CAST(get_current_timestamp() AS TIMESTAMP)',
    QUARTER: ({ args: [date], weekStart }) => datePartSql('quarter', date.sql, weekStart),
    TODAY: () => 'CAST(CAST(get_current_timestamp() AS TIMESTAMP) AS DATE)',
    WEEK: ({ args: [date], weekStart }) => datePartSql('week', date.sql, weekStart),
    YEAR: ({ args: [date], weekStart }) => datePartSql('year', date.sql, weekStart),
    ISOYEAR: ({ args: [date], weekStart }) => datePartSql('iso-year', date.sql, weekStart),
    ISOQUARTER: ({ args: [date], weekStart }) => datePartSql('iso-quarter', date.sql, weekStart),
    ISOWEEK: ({ args: [date], weekStart }) => datePartSql('iso-week', date.sql, weekStart),
    ISOWEEKDAY: ({ args: [date], weekStart }) => datePartSql('iso-weekday', date.sql, weekStart),

    // Type conversion. Dates count days from Tableau's day zero, 1899-12-30.
    STR: ({ args: [x] }) => `CAST(${x.sql} AS VARCHAR)`,
    INT: ({ args: [x] }) => {
        switch (x.type) {
            case 'integer':
                return x.sql;
            case 'float':
                return `TRY_CAST(trunc(${x.sql}) AS BIGINT)`;
            case 'boolean':
                return `CAST(${x.sql} AS BIGINT)`;
            case 'date':
                return `date_diff('day', ${DAY_ZERO}, ${x.sql})`;
            case 'datetime':
                return `TRY_CAST(trunc(${daysSinceZero(x.sql)}) AS BIGINT)`;
            default:
                return `TRY_CAST(trunc(TRY_CAST(${x.sql} AS DOUBLE)) AS BIGINT)`;
        }
    },
    FLOAT: ({ args: [x] }) => {
        switch (x.type) {
            case 'integer':
            case 'float':
            case 'boolean':
                return `CAST(${x.sql} AS DOUBLE)`;
            case 'date':
            case 'datetime':
                return daysSinceZero(x.sql);
            default:
                return `TRY_CAST(${x.sql} AS DOUBLE)`;
        }
    },
    DATE: ({ args: [x] }) => {
        switch (x.type) {
            case 'integer':
            case 'float':
                return guard(`${DAY_ZERO} + CAST(floor(${x.sql}) AS INTEGER)`, x.level);
            case 'date':
                return x.sql;
            case 'datetime':
                return `CAST(${x.sql} AS DATE)`;
            case 'boolean':
                return 'CAST(NULL AS DATE)';
            default:
                return `TRY_CAST(${x.sql} AS DATE)`;
        }
    },
    DATETIME: ({ args: [x], level }) => {
        switch (x.type) {
            case 'integer':
            case 'float':
                return addDaysSql(`TIMESTAMP '1899-12-30'`, x.sql, 'datetime', false, level);
            case 'date':
            case 'datetime':
                return `CAST(${x.sql} AS TIMESTAMP)`;
            case 'boolean':
                return 'CAST(NULL AS TIMESTAMP)';
            default:
                return `TRY_CAST(${x.sql} AS TIMESTAMP)`;
        }
    },

    // Logical. IIF gives `unknown` (or NULL) when the test is NULL.
    IIF: ({ args: [test, then, otherwise, unknown] }) =>
        `CASE WHEN ${test.sql} THEN ${then.sql} WHEN NOT ${test.sql} THEN ${otherwise.sql}` +
        `${unknown ? ` ELSE ${unknown.sql}` : ''} END`,
    IFNULL: ({ args: [x, fallback] }) => call('coalesce', x, fallback),
    ISNULL: ({ args: [x] }) => `(${x.sql} IS NULL)`,

    // Aggregates. Every one skips NULLs, and is NULL over only NULLs.
    // MIN and MAX of two values are row-level, and NULL when either is.
    MIN: ({ args: [a, b] }) => (b ? pairwise('least', a, b) : call('MIN', a)),
    MAX: ({ args: [a, b] }) => (b ? pairwise('greatest', a, b) : call('MAX', a)),
    // DuckDB sums integers into a HUGEINT, which Arrow hands over as a decimal
    SUM: ({ args: [x], returns }) =>
        returns === 'integer' ? `CAST(SUM(${x.sql}) AS BIGINT)` : call('SUM', x),
    AVG: ({ args: [x] }) => call('AVG', x),
    COUNT: ({ args: [x] }) => call('COUNT', x),
    COUNTD: ({ args: [x] }) => `COUNT(DISTINCT ${x.sql})`,
    // The single value, or NULL when the mark has several (shown as * by the renderer)
    ATTR: ({ args: [x] }) =>
        `CASE WHEN MIN(${x.sql}) IS NOT DISTINCT FROM MAX(${x.sql}) THEN MIN(${x.sql}) END`,
    MEDIAN: ({ args: [x] }) => call('MEDIAN', x),
    PERCENTILE: ({ args: [x, p] }) => {
        if (p.level !== 'constant') {
            throw new CalcSpanError('The percentile must be a constant, like 0.9.', p.node);
        }
        if (p.node.kind === 'number' && (p.node.value < 0 || p.node.value > 1)) {
            throw new CalcSpanError('The percentile must be between 0 and 1.', p.node);
        }
        return `quantile_cont(${x.sql}, ${p.sql})`;
    },
    STDEV: ({ args: [x] }) => call('stddev_samp', x),
    STDEVP: ({ args: [x] }) => call('stddev_pop', x),
    VAR: ({ args: [x] }) => call('var_samp', x),
    VARP: ({ args: [x] }) => call('var_pop', x),
    CORR: ({ args: [a, b] }) => call('corr', a, b),
    COVAR: ({ args: [a, b] }) => call('covar_samp', a, b),
    COVARP: ({ args: [a, b] }) => call('covar_pop', a, b),
};

function pairwise(name: 'least' | 'greatest', a: SqlArg, b: SqlArg) {
    return `CASE WHEN ${a.sql} IS NULL OR ${b.sql} IS NULL THEN NULL ELSE ${call(name, a, b)} END`;
}

function daysSinceZero(sql: string) {
    return `((epoch(CAST(${sql} AS TIMESTAMP)) - epoch(TIMESTAMP '1899-12-30')) / 86400)`;
}

// Names of the functions this file compiles, for tests that check the catalog is covered
export const sqlFunctionNames = Object.keys(builders);

export function callSql(context: CallContext): string {
    const builder = builders[context.node.name];
    if (!builder) {
        throw new CalcSpanError(
            `${context.node.name} is not supported yet.`,
            context.node.nameSpan,
        );
    }
    return builder(context);
}
