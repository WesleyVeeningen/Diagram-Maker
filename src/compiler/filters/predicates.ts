// One filter condition as a SQL predicate on an expression, and the same condition as a
// JS test for step 9. Every value goes through literal(), never pasted in (risk R7).
import {
    findField,
    isDateType,
    type DataSource,
    type DataType,
    type DateOption,
    type FilterCondition,
    type ParameterRef,
    type Scalar,
} from '../../spec/index.ts';
import { fieldSql, type Path, type Report } from '../columns.ts';
import { datePartSql, dateTruncSql, literal } from '../sql.ts';
import type { CompileOptions } from '../types.ts';
import type { MarkTest } from './mask.ts';
import { formatIso, isSubDay, parseIso, relativeDateRange } from './relativeDate.ts';

export interface FilterEnv {
    dataSource: DataSource;
    options: CompileOptions;
    report: Report;
}

export interface Expression {
    sql: string;
    dataType: DataType;
}

// A field's row value, cut by a date option (YEAR(Order Date), MONTH truncation, ...)
export function fieldExpression(
    fieldId: string,
    date: DateOption | undefined,
    env: FilterEnv,
    path: Path,
): Expression | undefined {
    const field = findField(env.dataSource, fieldId);
    if (!field) {
        env.report('error', path, `Field "${fieldId}" doesn't exist`);
        return undefined;
    }
    const sql = fieldSql(field, env.dataSource, path, env.report, [], env.options.parameters);
    if (sql === undefined) return undefined;
    return withDate({ sql, dataType: field.dataType }, date, env.dataSource.weekStart);
}

export function withDate(
    expression: Expression,
    date: DateOption | undefined,
    weekStart: DataSource['weekStart'],
): Expression {
    const { sql, dataType } = expression;
    if (!date || !isDateType(dataType) || date.mode === 'exact') return expression;
    if (date.mode === 'part') {
        return { sql: datePartSql(date.part, sql, weekStart), dataType: 'integer' };
    }
    return { sql: dateTruncSql(date.level, sql, dataType, weekStart), dataType };
}

// A typed value or a parameter's current value
export function resolveValue<T extends Scalar>(
    value: T | ParameterRef,
    env: FilterEnv,
    path: Path,
): T | Scalar | undefined {
    if (value === null || typeof value !== 'object') return value;
    const parameter = env.options.parameters?.find((p) => p.id === value.parameter);
    if (!parameter) {
        env.report('error', path, `Parameter "${value.parameter}" has no value`);
        return undefined;
    }
    return parameter.value;
}

// A value as a literal of the expression's type. A plain date compared with a datetime
// becomes midnight.
function typedLiteral(value: Scalar, dataType: DataType): string {
    if (dataType === 'datetime' && typeof value === 'string' && value.length === 10) {
        return literal(`${value}T00:00:00`, dataType);
    }
    return literal(value, dataType);
}

// Null-safe: TRUE or FALSE, never NULL, so NOT flips it (an excluded list keeps nulls)
function orFalse(predicate: string) {
    return `COALESCE(${predicate}, FALSE)`;
}

// What a relative date filter keeps, as ISO bounds
export function relativeBounds(
    condition: Extract<FilterCondition, { kind: 'relativeDate' }>,
    dataType: DataType,
    env: FilterEnv,
    path: Path,
): { start: string; end: string; withTime: boolean } | undefined {
    const anchorValue =
        condition.anchor === undefined
            ? env.options.now
            : resolveValue(condition.anchor, env, path);
    if (anchorValue === undefined) {
        if (condition.anchor === undefined) {
            env.report('error', path, "Relative dates need today's date (CompileOptions.now)");
        }
        return undefined;
    }
    const anchor = typeof anchorValue === 'string' ? parseIso(anchorValue) : undefined;
    if (!anchor) {
        env.report('error', path, `"${anchorValue}" is not a date`);
        return undefined;
    }
    const needsN = condition.mode === 'lastN' || condition.mode === 'nextN';
    if (needsN && condition.n === undefined) {
        env.report('error', path, `"${condition.mode}" needs a number of ${condition.unit}s`);
        return undefined;
    }

    const range = relativeDateRange(
        condition.unit,
        condition.mode,
        condition.n ?? 1,
        anchor,
        env.dataSource.weekStart,
    );
    const withTime = dataType === 'datetime' || isSubDay(condition.unit);
    return {
        start: formatIso(range.start, withTime),
        end: formatIso(range.end, withTime),
        withTime,
    };
}

// A condition that works on single values (list, range, special, wildcard, relative date)
// as a predicate on `expression`. topN, compare, tuples and formula are placed by place.ts.
export function valueConditionSql(
    expression: Expression,
    condition: FilterCondition,
    env: FilterEnv,
    path: Path,
): string | undefined {
    const { sql, dataType } = expression;
    switch (condition.kind) {
        // Null is a normal member, so "keep null" is just null in the list
        case 'list': {
            const members = condition.values.filter((value) => value !== null);
            const parts: string[] = [];
            if (members.length > 0) {
                const values = members.map((value) => typedLiteral(value, dataType));
                parts.push(`${sql} IN (${values.join(', ')})`);
            }
            if (members.length < condition.values.length) parts.push(`${sql} IS NULL`);
            const keep = parts.length > 0 ? parts.join(' OR ') : 'FALSE';
            return condition.exclude ? `NOT ${orFalse(keep)}` : keep;
        }

        // Inclusive on both ends. No bounds keeps every non-null value.
        case 'range': {
            const parts: string[] = [];
            for (const [bound, op] of [
                [condition.min, '>='],
                [condition.max, '<='],
            ] as const) {
                if (bound === undefined) continue;
                const value = resolveValue(bound, env, path);
                if (value === undefined) return undefined;
                parts.push(`${sql} ${op} ${typedLiteral(value, dataType)}`);
            }
            const keep = parts.length > 0 ? parts.join(' AND ') : `${sql} IS NOT NULL`;
            return condition.includeNull ? `(${keep}) OR ${sql} IS NULL` : keep;
        }

        case 'special':
            return condition.keep === 'null' ? `${sql} IS NULL` : `${sql} IS NOT NULL`;

        // Case-insensitive. %, _ and \ in the pattern are matched as themselves.
        case 'wildcard': {
            if (condition.pattern === '') return condition.exclude ? 'FALSE' : 'TRUE';
            const escaped = condition.pattern.replace(/[\\%_]/g, (char) => `\\${char}`);
            const pattern = {
                contains: `%${escaped}%`,
                startsWith: `${escaped}%`,
                endsWith: `%${escaped}`,
                exact: escaped,
            }[condition.mode];
            const text = dataType === 'string' ? sql : `CAST(${sql} AS VARCHAR)`;
            const keep = `${text} ILIKE ${literal(pattern)} ESCAPE '\\'`;
            return condition.exclude ? `NOT ${orFalse(keep)}` : keep;
        }

        case 'relativeDate': {
            if (!isDateType(dataType)) {
                env.report('error', path, 'Relative date filters need a date field');
                return undefined;
            }
            const bounds = relativeBounds(condition, dataType, env, path);
            if (!bounds) return undefined;
            const type = bounds.withTime ? 'datetime' : 'date';
            const keep =
                `${sql} >= ${typedLiteral(bounds.start, type)} AND ` +
                `${sql} < ${typedLiteral(bounds.end, type)}`;
            return condition.includeNull ? `(${keep}) OR ${sql} IS NULL` : keep;
        }

        default:
            env.report('error', path, `A ${condition.kind} condition can't be used here`);
            return undefined;
    }
}

// The same conditions for step 9, as a test on a mark's value
export function markTest(
    condition: FilterCondition,
    dataType: DataType,
    env: FilterEnv,
    path: Path,
): MarkTest | undefined {
    switch (condition.kind) {
        case 'list':
        case 'special':
            return condition;
        case 'wildcard':
            return condition;
        case 'range': {
            const min =
                condition.min === undefined ? undefined : resolveValue(condition.min, env, path);
            const max =
                condition.max === undefined ? undefined : resolveValue(condition.max, env, path);
            if (min === undefined && condition.min !== undefined) return undefined;
            if (max === undefined && condition.max !== undefined) return undefined;
            const test: MarkTest = { kind: 'range', includeNull: condition.includeNull };
            if (typeof min === 'number' || typeof min === 'string') test.min = min;
            if (typeof max === 'number' || typeof max === 'string') test.max = max;
            return test;
        }
        case 'relativeDate': {
            const bounds = relativeBounds(condition, dataType, env, path);
            if (!bounds) return undefined;
            return {
                kind: 'range',
                min: bounds.start,
                before: bounds.end,
                includeNull: condition.includeNull,
            };
        }
        default:
            env.report(
                'error',
                path,
                `A ${condition.kind} condition can't be used on a table calc filter`,
            );
            return undefined;
    }
}
