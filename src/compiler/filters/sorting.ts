// Sorting the members of a header (Rows, Columns, Pages):
// - data source order and alphabetic: by value, ascending or descending
// - manual: the listed members first, in that order, then the rest ascending
// - field: by an aggregate over the whole view, like Region by SUM(Sales)
// - nested: by that aggregate inside each outer header, so every pane sorts on its own
//
// A field sort needs each member's value. It is a CTE over dimf (so it sees the context and
// dimension filters), read back into the marks as a column "s0", "s1", ... that assemble()
// sorts the headers by.
import {
    findField,
    MEASURE_NAMES,
    type DataSource,
    type FieldId,
    type Aggregation,
    type DataType,
    type ResolvedPill,
    type Scalar,
} from '../../spec/index.ts';
import { fieldSql, type Path, type Report } from '../columns.ts';
import type { StageContext } from '../extensions.ts';
import { aggregateSql, aggregationFits, literal, quoteId, SqlError } from '../sql.ts';
import { relationBefore } from '../stages.ts';
import type { HeaderLevel, QueryColumn } from '../types.ts';

export interface SortRequest {
    level: HeaderLevel;
    // Header levels outside this one, for a nested sort
    outer: HeaderLevel[];
    field: FieldId;
    aggregation: Aggregation;
    path: Path;
}

// Sets the order of one header level from its pill's sort. Field and nested sorts are
// collected, so addSorts() can build their CTEs once every filter is in place.
export function planSort(
    level: HeaderLevel,
    resolved: ResolvedPill,
    outer: HeaderLevel[],
    dataSource: DataSource,
    requests: SortRequest[],
    path: Path,
    report: Report,
) {
    const pill = resolved.pill;
    const sort = pill.sort;
    if (!sort || sort.by === 'dataSource') return;
    if (sort.by === 'alphabetic') {
        level.direction = sort.direction;
        return;
    }
    if (sort.by === 'manual') {
        level.order = sort.values;
        return;
    }

    // Measure Names keeps the order of the Measure Values shelf
    if (pill.field === MEASURE_NAMES) {
        report('warning', [...path, 'sort'], 'Measure Names can only be sorted by hand');
        return;
    }
    // A discrete measure header has no row value to group the sort by
    if (resolved.role !== 'dimension') {
        report('warning', [...path, 'sort'], 'Only dimensions can be sorted by a field');
        return;
    }
    if (!findField(dataSource, sort.field)) {
        report('error', [...path, 'sort'], `Sort field "${sort.field}" doesn't exist`);
        return;
    }
    level.direction = sort.direction;
    level.sortColumn = `s${requests.length}`;
    if (sort.by === 'nested' && outer.length > 0) level.sortNested = true;
    requests.push({
        level,
        outer: [...outer],
        field: sort.field,
        aggregation: sort.aggregation,
        path: [...path, 'sort'],
    });
}

// The CTEs behind field sorts, and their value columns in the marks
export function addSorts(context: StageContext) {
    const { dataSource, stages, columns, sorts, report } = context;
    const input = relationBefore(stages, 'viewLod');

    sorts.forEach((request, index) => {
        const { level } = request;
        // The header columns the value is keyed on. Measure Names isn't in the query.
        const keyLevels = level.sortNested ? [...request.outer, level] : [level];
        // Only dimensions key the CTE (planSort makes sure this level is one)
        const keys = keyLevels
            .map((keyLevel) => columns.find((column) => column.name === keyLevel.column))
            .filter((column): column is QueryColumn => column?.role === 'dimension');

        const field = findField(dataSource, request.field);
        const value =
            field && fieldSql(field, dataSource, request.path, report, [], context.parameters);
        if (!field || value === undefined || keys.length === 0) return;
        const { aggregation } = request;
        if (aggregation === 'agg' || !aggregationFits(aggregation, field.dataType)) {
            report('error', request.path, `Can't sort by ${aggregation} of "${field.name}"`);
            return;
        }

        const name = `sort_${index}`;
        const keySelect = keys.map((key, i) => `${key.sql} AS "$key${i}"`).join(', ');
        const total = aggregateSql(aggregation, value, field.dataType);
        stages.viewLod.push({
            name,
            sql: `SELECT ${keySelect}, ${total} AS "$value"\nFROM ${input}\nGROUP BY ALL`,
        });

        // Looked up per mark. The value only depends on the header, so grouping by it is safe.
        const match = keys
            .map((key, i) => `${name}."$key${i}" IS NOT DISTINCT FROM ${key.sql}`)
            .join(' AND ');
        const column = quoteId(level.sortColumn ?? `s${index}`);
        stages.marks.select.push(
            `(SELECT ${name}."$value" FROM ${name} WHERE ${match}) AS ${column}`,
        );
    });
}

// A manual sort member as a literal. One that isn't a valid date just never matches.
function orderLiteral(value: Scalar, dataType: DataType | undefined): string {
    try {
        return literal(value, dataType);
    } catch (error) {
        if (error instanceof SqlError) return 'NULL';
        throw error;
    }
}

// ORDER BY for the marks: headers in display order (pages, rows, columns), then the other
// dimensions, so marks come back in a stable order. Nulls sort last, like Tableau.
export function sortTerms(headers: HeaderLevel[], lod: string[], columns: QueryColumn[]): string[] {
    const seen = new Set<string>();
    const terms: string[] = [];
    const add = (column: string, direction: 'asc' | 'desc') => {
        if (seen.has(column) || column.startsWith('$')) return;
        seen.add(column);
        terms.push(`${quoteId(column)} ${direction.toUpperCase()} NULLS LAST`);
    };

    for (const level of headers) {
        if (seen.has(level.column) || level.column.startsWith('$')) continue;
        if (level.order && level.order.length > 0) {
            // Listed members by their position, the rest after them
            const dataType = columns.find((column) => column.name === level.column)?.dataType;
            const whens = level.order
                .map((value, index) => {
                    const test = `${quoteId(level.column)} IS NOT DISTINCT FROM ${orderLiteral(value, dataType)}`;
                    return `WHEN ${test} THEN ${index}`;
                })
                .join(' ');
            terms.push(`CASE ${whens} ELSE ${level.order.length} END ASC`);
        }
        if (level.sortColumn) add(level.sortColumn, level.direction);
        add(level.column, level.sortColumn ? 'asc' : level.direction);
    }
    lod.forEach((column) => add(column, 'asc'));
    return terms;
}
