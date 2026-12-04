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
import { calcFieldToSql, type SqlResult, type SqlScope } from '../calc/sql/index.ts';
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

// The SQL expression for one row's value of a field. Groups and sets come from later
// issues and are reported as not supported yet, so the view never shows wrong data.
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

        // Equal-width buckets: FLOOR(x / size) * size
        case 'bin': {
            if (typeof field.size !== 'number') {
                // TODO(#25): bin sizes from parameters
                report('error', path, `Bin "${field.name}" uses a parameter, not supported yet`);
                return undefined;
            }
            const of = findField(dataSource, field.of);
            if (!of || seen.includes(field.id)) {
                report('error', path, `Bin "${field.name}" points at a missing field`);
                return undefined;
            }
            const inner = fieldSql(of, dataSource, path, report, [...seen, field.id], parameters);
            if (inner === undefined) return undefined;
            const size = literal(field.size);
            return `FLOOR(${inner} / ${size}) * ${size}`;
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

        // TODO(#25): groups compile to CASE, sets to IN (...) or a step 4 CTE
        case 'group':
            report('error', path, `Group "${field.name}" is not supported yet`);
            return undefined;
        case 'set':
            report('error', path, `Set "${field.name}" is not supported yet`);
            return undefined;
    }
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
            const sql = fieldSql(inner, dataSource, [], (_, __, message) => errors.push(message));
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
