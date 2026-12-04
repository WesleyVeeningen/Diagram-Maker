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
    type Field,
    type Pill,
    type ResolvedPill,
} from '../spec/index.ts';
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

// The SQL expression for one row's value of a field. Calcs, groups and sets come from
// later issues and are reported as not supported yet, so the view never shows wrong data.
export function fieldSql(
    field: Field,
    dataSource: DataSource,
    path: Path,
    report: Report,
    seen: string[] = [],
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
            const inner = fieldSql(of, dataSource, path, report, [...seen, field.id]);
            if (inner === undefined) return undefined;
            const size = literal(field.size);
            return `FLOOR(${inner} / ${size}) * ${size}`;
        }

        // TODO(#22, #24): row-level calcs and FIXED LODs go into the `rows` stage
        case 'calc':
            report('error', path, `Calculated field "${field.name}" is not supported yet`);
            return undefined;

        // TODO(#25): groups compile to CASE, sets to IN (...) or a step 4 CTE
        case 'group':
            report('error', path, `Group "${field.name}" is not supported yet`);
            return undefined;
        case 'set':
            report('error', path, `Set "${field.name}" is not supported yet`);
            return undefined;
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
export function createColumnSet(dataSource: DataSource, report: Report) {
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

        const base = fieldSql(field, dataSource, path, report);
        if (base === undefined) return undefined;
        const value = withDate(base, resolved.pill.date, field.dataType, dataSource.weekStart);

        let sql = value.sql;
        let dataType = value.dataType;
        if (aggregation) {
            if (aggregation === 'agg') {
                // TODO(#22): aggregate calcs are compiled inline here
                report('error', path, `"${field.name}" can only be aggregated by its own calc`);
                return undefined;
            }
            if (!aggregationFits(aggregation, value.dataType)) {
                report('error', path, `Can't use ${aggregation} on "${field.name}"`);
                return undefined;
            }
            sql = aggregateSql(aggregation, value.sql, value.dataType);
            dataType = aggregateType(aggregation, value.dataType);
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
