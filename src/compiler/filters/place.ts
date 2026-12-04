// Puts every filter in its step of the order of operations (architecture.md §6,
// docs/recon/filters-analytics.md §1):
//
//   2 data source filters  → WHERE in dsf
//   3 context filters      → WHERE in ctx (a Top N in context: a subquery over dsf)
//   4 Top N / conditions   → a CTE over ctx with the members that pass
//   5 dimension filters    → WHERE in dimf (Top N and conditions: member of the step 4 CTE)
//   7 measure filters      → HAVING on the marks
//   9 table calc filters   → a post step that hides marks in JS
import {
    findField,
    type DataSource,
    type DateOption,
    type Diagnostic,
    type Filter,
    type FilterCondition,
    type SourceFilter,
} from '../../spec/index.ts';
import type { Path, Report } from '../columns.ts';
import type { StageContext } from '../extensions.ts';
import { aggregateSql, aggregateType, aggregationFits, literal, SqlError } from '../sql.ts';
import { relationBefore } from '../stages.ts';
import type { CompileOptions, QueryColumn } from '../types.ts';
import { formulaSql } from './formula.ts';
import {
    fieldExpression,
    markTest,
    resolveValue,
    valueConditionSql,
    type Expression,
    type FilterEnv,
} from './predicates.ts';

type Condition<K extends FilterCondition['kind']> = Extract<FilterCondition, { kind: K }>;
// The conditions that pick members by an aggregate: computed at step 4
type MemberCondition = Condition<'topN'> | Condition<'compare'> | Condition<'formula'>;

// Runs one filter's placement. A bad literal (a crafted date, say) becomes a diagnostic.
function guarded(report: Report, path: Path, place: () => void) {
    try {
        place();
    } catch (error) {
        if (!(error instanceof SqlError)) throw error;
        report('error', path, error.message);
    }
}

function envOf(context: StageContext): FilterEnv {
    return { dataSource: context.dataSource, options: context.options, report: context.report };
}

// ---------------------------------------------------------------------------------------
// Row-level predicates (steps 1, 2, 3 and 5)
// ---------------------------------------------------------------------------------------

function tuplesSql(condition: Condition<'tuples'>, env: FilterEnv, path: Path) {
    const expressions = condition.fields.map((ref) =>
        fieldExpression(ref.field, ref.date, env, path),
    );
    if (expressions.some((expression) => expression === undefined)) return undefined;

    const combinations = condition.values.map((tuple) => {
        const parts = (expressions as Expression[]).map((expression, index) => {
            const value = literal(tuple[index] ?? null, expression.dataType);
            return `${expression.sql} IS NOT DISTINCT FROM ${value}`;
        });
        return `(${parts.join(' AND ')})`;
    });
    const keep = combinations.length > 0 ? combinations.join(' OR ') : 'FALSE';
    return condition.exclude ? `NOT (${keep})` : keep;
}

// A filter that keeps or drops single rows. Undefined when it isn't row level (or broken).
function rowPredicate(
    filter: { field: string; date?: DateOption; condition: FilterCondition },
    env: FilterEnv,
    path: Path,
): string | undefined {
    const { condition } = filter;
    if (condition.kind === 'tuples') return tuplesSql(condition, env, path);
    if (condition.kind === 'formula') {
        const formula = formulaSql(
            condition.formula,
            env.dataSource,
            env.options.parameters ?? [],
            path,
            env.report,
        );
        if (!formula) return undefined;
        if (formula.level === 'aggregate') {
            env.report('error', path, 'This filter only takes a row-level formula');
            return undefined;
        }
        return formula.sql;
    }
    const expression = fieldExpression(filter.field, filter.date, env, path);
    if (!expression) return undefined;
    return valueConditionSql(expression, condition, env, path);
}

function isMemberCondition(condition: FilterCondition, env: FilterEnv): boolean {
    if (condition.kind === 'topN' || condition.kind === 'compare') return true;
    if (condition.kind !== 'formula') return false;
    // An aggregate formula picks members, a row-level one filters rows. Checked quietly
    // here; the real placement reports any problem.
    const quiet: Report = () => {};
    const formula = formulaSql(
        condition.formula,
        env.dataSource,
        env.options.parameters ?? [],
        [],
        quiet,
    );
    return formula?.level === 'aggregate';
}

// Step 1, for src/data: the WHERE predicates to build the table with. Changing them means
// loading the table again, like refreshing an extract.
export function extractFilterPredicates(
    dataSource: DataSource,
    options: CompileOptions = {},
): { predicates: string[]; diagnostics: Diagnostic[] } {
    const diagnostics: Diagnostic[] = [];
    const report: Report = (severity, path, message) =>
        diagnostics.push({ severity, message, path });
    const env: FilterEnv = { dataSource, options, report };
    return {
        predicates: sourcePredicates(dataSource.extractFilters, 'extractFilters', env),
        diagnostics,
    };
}

// Step 2 on its own, for queries outside the marks query (filter card domains)
export function dataSourcePredicates(
    dataSource: DataSource,
    options: CompileOptions = {},
): { predicates: string[]; diagnostics: Diagnostic[] } {
    const diagnostics: Diagnostic[] = [];
    const report: Report = (severity, path, message) =>
        diagnostics.push({ severity, message, path });
    const env: FilterEnv = { dataSource, options, report };
    return {
        predicates: sourcePredicates(dataSource.dataSourceFilters, 'dataSourceFilters', env),
        diagnostics,
    };
}

function sourcePredicates(
    filters: SourceFilter[],
    key: 'extractFilters' | 'dataSourceFilters',
    env: FilterEnv,
): string[] {
    const predicates: string[] = [];
    filters.forEach((filter, index) => {
        const path = ['dataSource', key, index];
        guarded(env.report, path, () => {
            const predicate = rowPredicate(filter, env, path);
            if (predicate !== undefined) predicates.push(predicate);
        });
    });
    return predicates;
}

// Step 2: the same for every sheet on the data source
export function placeDataSourceFilters(context: StageContext) {
    const { dataSource, stages } = context;
    const env = envOf(context);
    stages.dataSourceFilters.push(
        ...sourcePredicates(dataSource.dataSourceFilters, 'dataSourceFilters', env),
    );
}

// ---------------------------------------------------------------------------------------
// Step 4: members picked by an aggregate (Top N, "by field", "by formula")
// ---------------------------------------------------------------------------------------

// SELECT the members of `key` that pass, over `input`
function memberQuery(
    key: Expression,
    condition: MemberCondition,
    input: string,
    env: FilterEnv,
    path: Path,
): string | undefined {
    const select = `SELECT ${key.sql} AS "$member"\nFROM ${input}\nGROUP BY ALL`;

    if (condition.kind === 'formula') {
        const formula = formulaSql(
            condition.formula,
            env.dataSource,
            env.options.parameters ?? [],
            path,
            env.report,
        );
        if (!formula) return undefined;
        return `${select}\nHAVING ${formula.sql}`;
    }

    // The aggregate members are ranked or compared by
    const by = fieldExpression(condition.by, undefined, env, path);
    if (!by) return undefined;
    if (!aggregationFits(condition.aggregation, by.dataType) || condition.aggregation === 'agg') {
        env.report('error', path, `Can't use ${condition.aggregation} on "${condition.by}"`);
        return undefined;
    }
    const aggregate = aggregateSql(condition.aggregation, by.sql, by.dataType);

    if (condition.kind === 'compare') {
        const value = resolveValue(condition.value, env, path);
        if (value === undefined) return undefined;
        return `${select}\nHAVING ${aggregate} ${condition.op} ${literal(value)}`;
    }

    // Top N: ties go to the member that sorts first, so the answer is always the same
    const n = resolveValue(condition.n, env, path);
    if (n === undefined) return undefined;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
        env.report('error', path, `Top N needs a whole number, not "${n}"`);
        return undefined;
    }
    const direction = condition.direction === 'top' ? 'DESC' : 'ASC';
    return (
        `${select}\nORDER BY ${aggregate} ${direction} NULLS LAST, "$member" ASC NULLS LAST\n` +
        `LIMIT ${n}`
    );
}

// True for rows whose `key` is one of the members. Null is a member like any other.
function memberOf(key: Expression, members: string) {
    return (
        `EXISTS (SELECT 1 FROM ${members} AS "members" ` +
        `WHERE "members"."$member" IS NOT DISTINCT FROM ${key.sql})`
    );
}

// Step 4 → 5: a CTE over ctx per dimension filter with a Top N or a condition
export function placeMemberFilters(context: StageContext) {
    const { sheet, stages, report } = context;
    const env = envOf(context);
    const input = relationBefore(stages, 'fixed');

    sheet.filters.forEach((filter, index) => {
        if (filter.stage !== 'dimension' || !isMemberCondition(filter.condition, env)) return;
        const path = ['filters', index];
        guarded(report, path, () => {
            const key = fieldExpression(filter.field, filter.date, env, path);
            if (!key) return;
            const query = memberQuery(key, filter.condition as MemberCondition, input, env, path);
            if (!query) return;
            const name = `filter_${index}`;
            stages.fixed.push({ name, sql: query });
            stages.dimensionFilters.push(memberOf(key, name));
        });
    });
}

// ---------------------------------------------------------------------------------------
// Steps 3, 5 and 7
// ---------------------------------------------------------------------------------------

// The aggregate a measure filter compares, like SUM("sales")
function measureExpression(
    filter: Filter,
    env: FilterEnv,
    aggregate: boolean,
    path: Path,
): Expression | undefined {
    const row = fieldExpression(filter.field, filter.date, env, path);
    if (!row) return undefined;
    // Aggregation off: every mark is one row, so the filter is row level too
    if (!aggregate) return row;

    const aggregation = filter.aggregation;
    if (!aggregation || aggregation === 'agg' || !aggregationFits(aggregation, row.dataType)) {
        env.report('error', path, `Can't use ${aggregation ?? 'no aggregation'} on this filter`);
        return undefined;
    }
    return {
        sql: aggregateSql(aggregation, row.sql, row.dataType),
        dataType: aggregateType(aggregation, row.dataType),
    };
}

function placeContextFilter(filter: Filter, context: StageContext, path: Path) {
    const env = envOf(context);
    const { stages } = context;

    if (isMemberCondition(filter.condition, env)) {
        // A Top N in context is computed over the data source filters' output, and the
        // other context filters apply next to it, not before it
        const key = fieldExpression(filter.field, filter.date, env, path);
        if (!key) return;
        const input = relationBefore(stages, 'ctx');
        const query = memberQuery(key, filter.condition as MemberCondition, input, env, path);
        if (query) stages.contextFilters.push(memberOf(key, `(${query})`));
        return;
    }
    const predicate = rowPredicate(filter, env, path);
    if (predicate !== undefined) stages.contextFilters.push(predicate);
}

function placeMeasureFilter(filter: Filter, context: StageContext, path: Path) {
    const env = envOf(context);
    const { stages, sheet } = context;
    const aggregate = sheet.options.aggregateMeasures;
    const { condition } = filter;
    const target = aggregate ? stages.marks.having : stages.dimensionFilters;

    if (condition.kind === 'formula') {
        const formula = formulaSql(
            condition.formula,
            env.dataSource,
            env.options.parameters ?? [],
            path,
            env.report,
        );
        if (formula) target.push(formula.sql);
        return;
    }
    if (condition.kind === 'topN' || condition.kind === 'compare' || condition.kind === 'tuples') {
        env.report('error', path, `A ${condition.kind} condition runs on a dimension filter`);
        return;
    }
    const expression = measureExpression(filter, env, aggregate, path);
    if (!expression) return;
    const predicate = valueConditionSql(expression, condition, env, path);
    if (predicate !== undefined) target.push(predicate);
}

// Steps 3, 5 and 7. Top N and conditions on dimension filters are placed by
// placeMemberFilters (step 4), table calc filters by placeTableCalcFilters (step 9).
export function placeSheetFilters(context: StageContext) {
    const { sheet, report } = context;
    const env = envOf(context);

    sheet.filters.forEach((filter, index) => {
        const path = ['filters', index];
        guarded(report, path, () => {
            switch (filter.stage) {
                case 'context':
                    placeContextFilter(filter, context, path);
                    break;
                case 'dimension':
                    if (isMemberCondition(filter.condition, env)) break;
                    {
                        const predicate = rowPredicate(filter, env, path);
                        if (predicate !== undefined)
                            context.stages.dimensionFilters.push(predicate);
                    }
                    break;
                case 'measure':
                    placeMeasureFilter(filter, context, path);
                    break;
                case 'tableCalc':
                    break;
            }
        });
    });
}

// ---------------------------------------------------------------------------------------
// Step 9
// ---------------------------------------------------------------------------------------

function dateKey(date: DateOption | undefined) {
    return JSON.stringify(!date || date.mode === 'exact' ? { mode: 'exact' } : date);
}

// The marks column a table calc filter reads: one the view already has, or a hidden one
function maskColumn(
    filter: Filter,
    context: StageContext,
    env: FilterEnv,
    path: Path,
    index: number,
): { name: string; dataType: QueryColumn['dataType'] } | undefined {
    const { dataSource, columns, stages, sheet } = context;
    const field = findField(dataSource, filter.field);
    if (!field) {
        env.report('error', path, `Field "${filter.field}" doesn't exist`);
        return undefined;
    }
    const aggregate = sheet.options.aggregateMeasures;
    const aggregation = !aggregate
        ? undefined
        : (filter.aggregation ?? (field.role === 'measure' ? field.defaultAggregation : undefined));

    const existing = columns.find(
        (column) =>
            column.field === field.id &&
            dateKey(column.date) === dateKey(filter.date) &&
            column.aggregation === aggregation &&
            (aggregation !== undefined || column.role === 'dimension' || !aggregate),
    );
    if (existing) return { name: existing.name, dataType: existing.dataType };

    // Not in the view: aggregate it (a dimension as ATTR), so it doesn't split the marks
    const row = fieldExpression(field.id, filter.date, env, path);
    if (!row) return undefined;
    const how = aggregation ?? (aggregate ? 'attr' : undefined);
    let sql = row.sql;
    let dataType = row.dataType;
    if (how) {
        if (how === 'agg' || !aggregationFits(how, row.dataType)) {
            env.report('error', path, `Can't use ${how} on "${field.name}"`);
            return undefined;
        }
        sql = aggregateSql(how, row.sql, row.dataType);
        dataType = aggregateType(how, row.dataType);
    }
    const name = `t${index}`;
    stages.marks.select.push(`${sql} AS "${name}"`);
    return { name, dataType };
}

// The column a table calc filter tests. A quick table calc on the filter's field, or a
// calculated field that is a table calc, is computed by src/calc/table-calcs (#23) from the
// field's aggregate. Anything else is the aggregate itself.
function tableCalcColumn(filter: Filter, context: StageContext, path: Path, index: number) {
    const env = envOf(context);
    const field = findField(context.dataSource, filter.field);
    const { tableCalcs } = context;
    if (tableCalcs.isTableCalcField(field)) return tableCalcs.filterColumn(filter, path, context);
    const base = maskColumn(filter, context, env, path, index);
    if (!base || !filter.tableCalc) return base;
    return tableCalcs.filterColumn(filter, path, context, base);
}

// Step 9: one post step per table calc filter, after the table calcs and totals
export function placeTableCalcFilters(context: StageContext) {
    const { sheet, post, report } = context;
    const env = envOf(context);

    sheet.filters.forEach((filter, index) => {
        if (filter.stage !== 'tableCalc') return;
        const path = ['filters', index];
        guarded(report, path, () => {
            const column = tableCalcColumn(filter, context, path, index);
            if (!column) return;
            const keep = markTest(filter.condition, column.dataType, env, path);
            if (keep)
                post.push({
                    kind: 'tableCalcFilter',
                    filter: filter.id,
                    column: column.name,
                    keep,
                });
        });
    });
}
