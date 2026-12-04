// Turns pills into the columns of the marks query: a SQL expression per field, captions,
// and one shared column for pills that ask for the same thing.
import {
    findField,
    isDateType,
    MEASURE_NAMES,
    MEASURE_VALUES,
    resolvePill,
    type Aggregation,
    type DataSource,
    type DataType,
    type DateOption,
    type Diagnostic,
    type CalcField,
    type Field,
    type Parameter,
    type Pill,
    type ResolvedPill,
} from '../spec/index.ts';
import { quickCaption } from '../calc/table-calcs/quick.ts';
import {
    binSize,
    binSql,
    groupSql,
    IN_LABEL,
    OUT_LABEL,
    setMembershipSql,
    type Resolved,
    type SetEnv,
} from '../calc/params/index.ts';
import { calcFieldToSql, formulaToSql, type SqlResult, type SqlScope } from '../calc/sql/index.ts';
import {
    aggregateSql,
    aggregateType,
    aggregationFits,
    datePartSql,
    dateTruncSql,
    literal,
    quoteId,
} from './sql.ts';
import type { QueryColumn } from './types.ts';

export type Path = (string | number)[];
export type Report = (severity: Diagnostic['severity'], path: Path, message: string) => void;

// The SQL expression for one row's value of a field: a column, a row-level calc, or a bin,
// group or set (src/calc/params, #25)
export function fieldSql(
    field: Field,
    dataSource: DataSource,
    path: Path,
    report: Report,
    seen: string[] = [],
    parameters: Parameter[] = [],
): string | undefined {
    switch (field.source) {
        // The data source view dsv_<id> (src/data) exposes every column field by its id,
        // already cast to the field's data type
        case 'column':
            return quoteId(field.id);

        // Equal-width buckets: FLOOR(x / size) * size, the size typed or from a parameter (#25)
        case 'bin': {
            const size = binSize(field, parameters);
            if (!size.ok) {
                report('error', path, size.error);
                return undefined;
            }
            const inner = innerSql(field, 'Bin');
            return inner === undefined ? undefined : binSql(inner, size.value);
        }

        // Row-level calcs are columns of the `rows` stage, by id (addRowCalcs). Aggregate
        // calcs only exist per mark, so they are read through createColumnSet's AGG.
        case 'calc': {
            const calc = compileCalc(field, dataSource, parameters);
            if (!calc.ok) {
                reportCalc(field, calc.diagnostics, path, report);
                return undefined;
            }
            if (calc.level === 'aggregate') {
                report('error', path, `"${field.name}" aggregates itself, so it can only be AGG`);
                return undefined;
            }
            return quoteId(field.id);
        }

        // Groups compile to CASE (#25)
        case 'group': {
            const inner = innerSql(field, 'Group');
            const of = findField(dataSource, field.of);
            return inner === undefined || !of ? undefined : groupSql(inner, field, of.dataType);
        }

        // Sets are a TRUE/FALSE test: IN (...) for a fixed set, EXISTS over the set's own
        // step 4 CTE for a computed one (addSetCtes) (#25)
        case 'set': {
            const test = setMembershipSql(field, setEnv(dataSource, parameters, seen));
            if (!test.ok) {
                report('error', path, test.error);
                return undefined;
            }
            return test.value;
        }
    }

    // The SQL of the field a bin or group is made from
    function innerSql(derived: Field & { of: string }, what: string): string | undefined {
        const of = findField(dataSource, derived.of);
        if (!of || seen.includes(derived.id)) {
            report('error', path, `${what} "${derived.name}" points at a missing field`);
            return undefined;
        }
        return fieldSql(of, dataSource, path, report, [...seen, derived.id], parameters);
    }
}

// What sets read: the dimension they are on, aggregates and condition formulas per member.
// The dimension is read like any field. Aggregates and formulas only run inside a set's CTE
// over ctx, where row-level calcs aren't columns yet, so calcs are inlined there.
// `inline` is for the CTE: calcs are compiled in place instead of read from the rows stage.
export function setEnv(
    dataSource: DataSource,
    parameters: Parameter[],
    seen: string[] = [],
    inline = false,
) {
    const errors = (messages: string[], fallback: string) => messages[0] ?? fallback;
    const rowSql = (field: Field): Resolved<string> => {
        if (field.source === 'calc') {
            const calc = compileCalc(field, dataSource, parameters);
            if (!calc.ok) return { ok: false, error: `"${field.name}" has errors` };
            if (calc.level === 'aggregate') {
                return { ok: false, error: `"${field.name}" aggregates itself` };
            }
            return { ok: true, value: calc.sql };
        }
        const messages: string[] = [];
        const sql = fieldSql(
            field,
            dataSource,
            [],
            (_, __, m) => messages.push(m),
            seen,
            parameters,
        );
        return sql === undefined
            ? { ok: false, error: errors(messages, `Can't read "${field.name}"`) }
            : { ok: true, value: sql };
    };
    const env: SetEnv = {
        parameters,
        findSet(id) {
            const field = findField(dataSource, id);
            return field?.source === 'set' ? field : undefined;
        },
        dimension(id) {
            const field = findField(dataSource, id);
            if (!field) return { ok: false, error: `field "${id}" doesn't exist` };
            if (seen.includes(field.id)) return { ok: false, error: 'it reads itself' };
            if (inline && field.source === 'calc') {
                const row = rowSql(field);
                return row.ok
                    ? { ok: true, value: { sql: row.value, dataType: field.dataType } }
                    : row;
            }
            const messages: string[] = [];
            const sql = fieldSql(
                field,
                dataSource,
                [],
                (_, __, m) => messages.push(m),
                [...seen],
                parameters,
            );
            if (sql === undefined) {
                return { ok: false, error: errors(messages, `Can't read "${field.name}"`) };
            }
            return { ok: true, value: { sql, dataType: field.dataType } };
        },
        aggregate(id, aggregation) {
            const field = findField(dataSource, id);
            if (!field) return { ok: false, error: `field "${id}" doesn't exist` };
            if (aggregation === 'agg') {
                if (field.source !== 'calc')
                    return { ok: false, error: `can't AGG "${field.name}"` };
                const calc = compileCalc(field, dataSource, parameters);
                if (!calc.ok || calc.level !== 'aggregate') {
                    return { ok: false, error: `"${field.name}" doesn't aggregate` };
                }
                return { ok: true, value: calc.sql };
            }
            if (!aggregationFits(aggregation, field.dataType)) {
                return { ok: false, error: `can't use ${aggregation} on "${field.name}"` };
            }
            const row = field.source === 'calc' ? rowSql(field) : env.dimension(id);
            if (!row.ok) return row;
            const sql = typeof row.value === 'string' ? row.value : row.value.sql;
            return { ok: true, value: aggregateSql(aggregation, sql, field.dataType) };
        },
        formula(formula) {
            const result = formulaToSql(formula, {
                fields: dataSource.fields,
                parameters,
                weekStart: dataSource.weekStart,
                dataSourceName: dataSource.name,
                readField: (inner) => {
                    const row = rowSql(inner);
                    return row.ok ? { sql: row.value } : { error: row.error };
                },
            });
            if (!result.ok) return { ok: false, error: result.diagnostics[0].message };
            if (result.level !== 'aggregate' && result.level !== 'constant') {
                return {
                    ok: false,
                    error: 'the condition must aggregate, like SUM([Sales]) > 100',
                };
            }
            if (result.dataType !== 'boolean') {
                return { ok: false, error: 'the condition must be true or false' };
            }
            return { ok: true, value: result.sql };
        },
    };
    return env;
}

// What a calc can read (src/calc/sql, #22). Other fields it reads go through fieldSql, so
// bins (and later groups and sets) work inside calcs too.
export function calcScope(dataSource: DataSource, parameters: Parameter[]): SqlScope {
    return {
        fields: dataSource.fields,
        parameters,
        weekStart: dataSource.weekStart,
        dataSourceName: dataSource.name,
        readField(inner) {
            // A bin of a calc reads the calc's column from the rows stage, which isn't there
            // yet while the rows stage itself is being computed
            let of: Field | undefined = inner;
            const chain: string[] = [];
            while (of?.source === 'bin' && !chain.includes(of.id)) {
                chain.push(of.id);
                of = findField(dataSource, of.of);
            }
            if (of?.source === 'calc') {
                return {
                    error: `[${inner.name}] is a bin of a calculation, not supported here yet.`,
                };
            }
            const errors: string[] = [];
            const sql = fieldSql(
                inner,
                dataSource,
                [],
                (_, __, message) => errors.push(message),
                [],
                parameters,
            );
            return sql === undefined
                ? { error: errors[0] ?? `Can't read [${inner.name}].` }
                : { sql };
        },
    };
}

// A calculated field as SQL
export function compileCalc(
    field: CalcField,
    dataSource: DataSource,
    parameters: Parameter[],
): SqlResult {
    return calcFieldToSql(field, calcScope(dataSource, parameters));
}

function reportCalc(
    field: CalcField,
    diagnostics: { message: string }[],
    path: Path,
    report: Report,
) {
    for (const diagnostic of diagnostics) {
        report('error', path, `"${field.name}": ${diagnostic.message}`);
    }
}

const dateCaptions: Record<string, string> = {
    year: 'YEAR',
    quarter: 'QUARTER',
    month: 'MONTH',
    week: 'WEEK',
    weekday: 'WEEKDAY',
    day: 'DAY',
    hour: 'HOUR',
    minute: 'MINUTE',
    second: 'SECOND',
};

const aggregationCaptions: Record<Aggregation, string> = {
    sum: 'SUM',
    avg: 'AVG',
    median: 'MEDIAN',
    count: 'CNT',
    countd: 'CNTD',
    min: 'MIN',
    max: 'MAX',
    attr: 'ATTR',
    stdev: 'STDEV',
    stdevp: 'STDEVP',
    var: 'VAR',
    varp: 'VARP',
    agg: 'AGG',
};

// The text on a pill: "Region", "YEAR(Order Date)", "SUM(Sales)", "CNT(Sales)"
export function pillCaption(resolved: ResolvedPill, aggregate = true): string {
    if (resolved.pill.field === MEASURE_NAMES) return 'Measure Names';
    if (resolved.pill.field === MEASURE_VALUES) return 'Measure Values';

    let caption = resolved.field?.name ?? resolved.pill.field;
    const date = resolved.pill.date;
    if (date && date.mode !== 'exact') {
        caption = `${dateCaptions[date.mode === 'part' ? date.part : date.level]}(${caption})`;
    }
    if (resolved.role === 'measure' && resolved.aggregation && aggregate) {
        caption = `${aggregationCaptions[resolved.aggregation]}(${caption})`;
    }
    // A quick table calc names what it does: "Running Sum of SUM(Sales)"
    const quick = resolved.pill.tableCalc?.quick;
    if (quick) caption = quickCaption(quick, caption);
    return caption;
}

// Applies a pill's date option to a date field's expression
function withDate(
    expr: string,
    date: DateOption | undefined,
    dataType: DataType,
    weekStart: DataSource['weekStart'],
): { sql: string; dataType: DataType } {
    if (!date || !isDateType(dataType) || date.mode === 'exact') return { sql: expr, dataType };
    if (date.mode === 'part') {
        return { sql: datePartSql(date.part, expr, weekStart), dataType: 'integer' };
    }
    return { sql: dateTruncSql(date.level, expr, dataType, weekStart), dataType };
}

function dateKey(date: DateOption | undefined) {
    if (!date) return 'exact';
    if (date.mode === 'part') return `part:${date.part}`;
    if (date.mode === 'trunc') return `trunc:${date.level}`;
    return 'exact';
}

// What a pill needs from the query
export interface ColumnRequest {
    role: 'dimension' | 'measure';
    // Undefined for a dimension, or a measure when measures are disaggregated
    aggregation?: Aggregation;
}

// The columns of one query. add() returns the existing column when another pill already
// asked for the same field, date option and aggregation.
export function createColumnSet(
    dataSource: DataSource,
    report: Report,
    parameters: Parameter[] = [],
) {
    const columns: QueryColumn[] = [];
    const byKey = new Map<string, QueryColumn>();
    let dimensionCount = 0;
    let measureCount = 0;

    function add(
        resolved: ResolvedPill,
        request: ColumnRequest,
        path: Path,
    ): QueryColumn | undefined {
        const field = resolved.field;
        if (!field) return undefined;

        const { aggregation } = request;
        const key = [request.role, field.id, dateKey(resolved.pill.date), aggregation].join('|');
        const existing = byKey.get(key);
        if (existing) {
            if (!existing.pills.includes(resolved.pill.id)) existing.pills.push(resolved.pill.id);
            return existing;
        }

        let sql: string;
        let dataType: DataType;
        if (aggregation === 'agg') {
            // An aggregate calc is compiled inline, at the view's level of detail
            const notOwnCalc = `"${field.name}" can only be aggregated by its own calc`;
            if (field.source !== 'calc') {
                report('error', path, notOwnCalc);
                return undefined;
            }
            const calc = compileCalc(field, dataSource, parameters);
            if (!calc.ok) {
                reportCalc(field, calc.diagnostics, path, report);
                return undefined;
            }
            if (calc.level !== 'aggregate') {
                report('error', path, notOwnCalc);
                return undefined;
            }
            sql = calc.sql;
            dataType = isDataType(calc.dataType) ? calc.dataType : field.dataType;
        } else {
            const base = fieldSql(field, dataSource, path, report, [], parameters);
            if (base === undefined) return undefined;
            const value = withDate(base, resolved.pill.date, field.dataType, dataSource.weekStart);
            sql = value.sql;
            dataType = value.dataType;
            // A set as a dimension draws In and Out headers (#25). In calcs and filters it
            // stays TRUE/FALSE.
            if (field.source === 'set' && request.role === 'dimension' && !aggregation) {
                sql = `CASE WHEN ${sql} THEN ${literal(IN_LABEL)} ELSE ${literal(OUT_LABEL)} END`;
                dataType = 'string';
            }
        }

        if (aggregation && aggregation !== 'agg') {
            if (!aggregationFits(aggregation, dataType)) {
                report('error', path, `Can't use ${aggregation} on "${field.name}"`);
                return undefined;
            }
            sql = aggregateSql(aggregation, sql, dataType);
            dataType = aggregateType(aggregation, dataType);
        }

        const name = request.role === 'dimension' ? `d${dimensionCount++}` : `m${measureCount++}`;
        const column: QueryColumn = {
            name,
            role: request.role,
            sql,
            field: field.id,
            dataType,
            caption: pillCaption(resolved, aggregation !== undefined),
            pills: [resolved.pill.id],
        };
        if (resolved.pill.date) column.date = resolved.pill.date;
        if (aggregation) column.aggregation = aggregation;

        columns.push(column);
        byKey.set(key, column);
        return column;
    }

    return { columns, add };
}

// The checker's 'null' and 'unknown' aren't column types
function isDataType(type: string): type is DataType {
    return type !== 'null' && type !== 'unknown';
}

// resolvePill, with an error when the pill's field is gone
export function resolveOrReport(
    pill: Pill,
    dataSource: DataSource,
    path: Path,
    report: Report,
): ResolvedPill | undefined {
    const resolved = resolvePill(pill, dataSource);
    if (!resolved) report('error', path, `Field "${pill.field}" doesn't exist`);
    return resolved;
}
