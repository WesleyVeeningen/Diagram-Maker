// The two places the compiler (src/compiler/extensions.ts) hands LODs their stages:
//
// - addFixedLods, right after the row-level calcs: every FIXED the query reads becomes a
//   step 4 CTE joined into the rows stage
// - addViewLods: every measure that reads an INCLUDE or EXCLUDE is computed in step 6 and
//   looked up per mark
//
// The types here are the parts of the compiler's StageContext these need, so src/calc
// doesn't depend on src/compiler.
import {
    findField,
    findPill,
    type Aggregation,
    type CalcField,
    type DataSource,
    type DateOption,
    type Diagnostic,
    type FilterCondition,
    type Id,
    type Sheet,
} from '../../spec/index.ts';
import type { Expr } from '../ast.ts';
import { CalcSqlError, quoteId } from '../sql/quote.ts';
import { formulaToSql, type SqlScope } from '../sql/toSql.ts';
import { LodError, LodPlanner, type LodDim, type LodRelations, type LodStages } from './plan.ts';
import { fixedKeysIn, readsViewLod } from './token.ts';

type Path = (string | number)[];

export interface LodColumn {
    name: string;
    role: 'dimension' | 'measure';
    sql: string;
    field?: Id;
    aggregation?: Aggregation;
    date?: DateOption;
    pills: Id[];
}

export interface LodQueryStages extends LodStages {
    dataSourceFilters: string[];
    contextFilters: string[];
    dimensionFilters: string[];
    marks: { select: string[]; having: string[] };
    orderBy: string[];
}

export interface LodStageContext {
    sheet: Sheet;
    dataSource: DataSource;
    stages: LodQueryStages;
    columns: LodColumn[];
    // Header levels sorted by a field
    sorts: { field: Id; path: Path }[];
    report: (severity: Diagnostic['severity'], path: Path, message: string) => void;
    // The calc scope (compileCalc's), and the relations steps 4 and 6 read
    scope: SqlScope;
    relations: LodRelations;
}

// One planner per query, shared by both hooks
const planners = new WeakMap<LodQueryStages, LodPlanner>();

function plannerFor(context: LodStageContext): LodPlanner {
    let planner = planners.get(context.stages);
    if (!planner) {
        planner = new LodPlanner(context.scope, context.stages, context.relations);
        planners.set(context.stages, planner);
    }
    return planner;
}

// Turns a planning failure into a diagnostic
function guarded(context: LodStageContext, path: Path, plan: () => void): boolean {
    try {
        plan();
        return true;
    } catch (error) {
        if (!(error instanceof CalcSqlError || error instanceof LodError)) throw error;
        context.report('error', path, error.message);
        return false;
    }
}

// ---------------------------------------------------------------------------------------
// Step 4: FIXED
// ---------------------------------------------------------------------------------------

export function addFixedLods(context: LodStageContext) {
    const { sheet, dataSource, stages } = context;
    const planner = plannerFor(context);

    checkFilters(context, planner);
    addFilteredCalcs(context, planner);

    // Everything compiled so far that runs after step 4
    const sql = [
        ...stages.rowColumns,
        ...stages.dimensionFilters,
        ...stages.marks.select,
        ...stages.marks.having,
        ...stages.orderBy,
    ].join('\n');
    if (fixedKeysIn(sql).length === 0) return;

    // The FIXED columns in it come from calcs and filter formulas: compile those again,
    // remembering each FIXED, so its column can be planned
    for (const field of dataSource.fields) {
        if (field.source === 'calc') planner.collect(field.formula, field.id);
    }
    for (const filter of [...sheet.filters, ...dataSource.dataSourceFilters]) {
        if (filter.condition.kind === 'formula') planner.collect(filter.condition.formula);
    }
    guarded(context, [], () => planner.joinFixedIntoRows(sql));
}

// Filters after step 4 and sorts read a row-level calc as a column of the rows stage, like
// a filter on a FIXED result (architecture.md §6, step 5). The compiler only adds the calcs
// on shelves, so add the ones that are only filtered or sorted on.
function addFilteredCalcs(context: LodStageContext, planner: LodPlanner) {
    const { sheet, dataSource, stages } = context;
    const fieldIds = [
        ...sheet.filters.filter((filter) => filter.stage !== 'context').map((f) => f.field),
        ...context.sorts.map((sort) => sort.field),
    ];
    for (const id of new Set(fieldIds)) {
        const field = findField(dataSource, id);
        if (field?.source !== 'calc') continue;
        const column = ` AS ${quoteId(field.id)}`;
        if (stages.rowColumns.some((sql) => sql.endsWith(column))) continue;
        const result = formulaToSql(field.formula, planner.plain, field.id);
        if (result.ok && (result.level === 'row' || result.level === 'constant')) {
            stages.rowColumns.push(`${result.sql}${column}`);
        }
    }
}

// What a formula or a field reads, through the calcs it uses
interface LodUse {
    fixed: boolean;
    view: boolean;
}

function lodUse(planner: LodPlanner, formula: string | undefined): LodUse {
    const use = { fixed: false, view: false };
    if (formula === undefined) return use;
    const scope: SqlScope = {
        ...planner.plain,
        translate(expr: Expr) {
            if (expr.kind === 'lod') use[expr.type === 'fixed' ? 'fixed' : 'view'] = true;
            return undefined;
        },
    };
    formulaToSql(formula, scope);
    return use;
}

function isAggregate(planner: LodPlanner, formula: string): boolean {
    const result = formulaToSql(formula, planner.plain);
    return result.ok && result.level === 'aggregate';
}

function calcFormula(dataSource: DataSource, fieldId: Id | undefined): string | undefined {
    const field = fieldId === undefined ? undefined : findField(dataSource, fieldId);
    return field?.source === 'calc' ? field.formula : undefined;
}

// Everything a filter reads: its field, the field Top N or a condition ranks by, its formula
function filterUse(planner: LodPlanner, dataSource: DataSource, filter: Filterish): LodUse {
    const { condition } = filter;
    const formulas = [calcFormula(dataSource, filter.field)];
    if (condition.kind === 'topN' || condition.kind === 'compare') {
        formulas.push(calcFormula(dataSource, condition.by));
    }
    if (condition.kind === 'formula') formulas.push(condition.formula);
    const uses = formulas.map((formula) => lodUse(planner, formula));
    return { fixed: uses.some((u) => u.fixed), view: uses.some((u) => u.view) };
}

interface Filterish {
    field: Id;
    condition: FilterCondition;
}

const BEFORE_FIXED = 'FIXED level of detail expressions run after context and data source filters';
const BEFORE_VIEW_LOD = 'INCLUDE and EXCLUDE run after dimension filters';

// A filter can only read an LOD that is computed before its step
function checkFilters(context: LodStageContext, planner: LodPlanner) {
    const { sheet, dataSource, report } = context;

    dataSource.dataSourceFilters.forEach((filter, index) => {
        const use = filterUse(planner, dataSource, filter);
        if (use.fixed || use.view) {
            report('error', ['dataSource', 'dataSourceFilters', index], `${BEFORE_FIXED}`);
        }
    });

    sheet.filters.forEach((filter, index) => {
        const use = filterUse(planner, dataSource, filter);
        if (!use.fixed && !use.view) return;
        const path = ['filters', index];
        const { condition } = filter;
        // Top N and aggregate conditions pick members in step 4 CTEs over ctx (#21)
        const picksMembers =
            condition.kind === 'topN' ||
            condition.kind === 'compare' ||
            (condition.kind === 'formula' && isAggregate(planner, condition.formula));

        if (filter.stage === 'context') {
            report(
                'error',
                path,
                `${use.fixed ? BEFORE_FIXED : BEFORE_VIEW_LOD}, so a context filter can't use one`,
            );
        } else if (filter.stage === 'dimension' && picksMembers) {
            report(
                'error',
                path,
                "Top N and condition filters can't use level of detail expressions yet",
            );
        } else if (filter.stage === 'dimension' && use.view) {
            report('error', path, `${BEFORE_VIEW_LOD}, so a dimension filter can't use one`);
        } else if (use.view) {
            report('error', path, "Filters on INCLUDE or EXCLUDE results aren't supported yet");
        }
    });

    for (const sort of context.sorts) {
        if (lodUse(planner, calcFormula(dataSource, sort.field)).view) {
            report('error', sort.path, "Sorting by INCLUDE or EXCLUDE results isn't supported yet");
        }
    }
}

// ---------------------------------------------------------------------------------------
// Step 6: INCLUDE and EXCLUDE
// ---------------------------------------------------------------------------------------

const aggregateFunctions: Record<Exclude<Aggregation, 'agg'>, string> = {
    sum: 'SUM',
    avg: 'AVG',
    median: 'MEDIAN',
    count: 'COUNT',
    countd: 'COUNTD',
    min: 'MIN',
    max: 'MAX',
    attr: 'ATTR',
    stdev: 'STDEV',
    stdevp: 'STDEVP',
    var: 'VAR',
    varp: 'VARP',
};

export function addViewLods(context: LodStageContext) {
    const { sheet, dataSource, stages, columns, report } = context;
    const planner = plannerFor(context);

    // The view's level of detail: every dimension in the query
    const view: LodDim[] = columns
        .filter((column) => column.role === 'dimension')
        .map((column) => ({
            sql: column.sql,
            field: column.field,
            date: dateKey(column.date),
        }));

    for (const column of columns) {
        const field = column.field === undefined ? undefined : findField(dataSource, column.field);
        if (field?.source !== 'calc') continue;
        const path = pillPath(sheet, column.pills[0]);
        const measure = viewMeasure(planner, field, column);
        if (measure === 'none') continue;
        if ('error' in measure) {
            report('error', path, `"${field.name}": ${measure.error}`);
            continue;
        }
        guarded(context, path, () => {
            const sql = planner.viewMeasure(measure.formula, measure.fieldId, view);
            const index = stages.marks.select.indexOf(`${column.sql} AS ${quoteId(column.name)}`);
            if (index < 0) throw new LodError(`"${field.name}" isn't in the query.`);
            stages.marks.select[index] = `${sql} AS ${quoteId(column.name)}`;
            column.sql = sql;
        });
    }
    planner.finish();
}

type ViewMeasure = { formula: string; fieldId?: Id } | { error: string } | 'none';

// The aggregate formula to compute a column at the view's level of detail, when it reads an
// INCLUDE or EXCLUDE
function viewMeasure(planner: LodPlanner, field: CalcField, column: LodColumn): ViewMeasure {
    if (column.aggregation === 'agg') {
        return readsViewLod(column.sql) ? { formula: field.formula, fieldId: field.id } : 'none';
    }
    const result = formulaToSql(field.formula, planner.plain, field.id);
    if (!result.ok || result.level !== 'viewLod') return 'none';

    if (column.role === 'dimension') {
        return { error: 'INCLUDE and EXCLUDE results are measures. Aggregate it, like SUM.' };
    }
    if (!column.aggregation) {
        return { error: 'INCLUDE and EXCLUDE need aggregated measures (Analysis → Aggregate).' };
    }
    if (column.date && column.date.mode !== 'exact') {
        return { error: "Dates of INCLUDE and EXCLUDE results can't be cut to a date part yet." };
    }
    const name = field.name.replaceAll(']', ']]');
    return { formula: `${aggregateFunctions[column.aggregation]}([${name}])` };
}

// A pill's date option the way LodDim writes it: 'part:year', 'trunc:month'
function dateKey(date: DateOption | undefined): string | undefined {
    if (!date || date.mode === 'exact') return undefined;
    return date.mode === 'part' ? `part:${date.part}` : `trunc:${date.level}`;
}

// Where a pill sits, as a diagnostic path (the way compile() reports pills)
function pillPath(sheet: Sheet, pillId: Id | undefined): Path {
    const located = pillId === undefined ? undefined : findPill(sheet, pillId);
    if (!located) return [];
    const { location } = located;
    if (location.shelf !== 'marks') return [location.shelf, location.index];
    const layerIndex = sheet.layers.findIndex((layer) => layer.id === location.layerId);
    const path: Path = ['layers', layerIndex, 'encodings', location.encoding];
    const listed = ['label', 'detail', 'tooltip'].includes(location.encoding);
    return listed ? [...path, location.index] : path;
}
