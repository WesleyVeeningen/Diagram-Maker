// Extension points: one function per stage that later issues own. compile() calls them in
// chain order, after it has filled the marks stage. A stage that isn't built yet reports the
// sheet features it would need, so a view that depends on them shows an error instead of
// quietly wrong numbers. The issue that owns a stage replaces the body of its function.
import {
    findField,
    type DataSource,
    type Field,
    type Parameter,
    type Sheet,
} from '../spec/index.ts';
import { addFixedLods, addViewLods, type LodStageContext } from '../calc/lod/index.ts';
import type { TableCalcPlanner, TableCalcStage } from '../calc/table-calcs/plan.ts';
import { setCteName, setCteSql, setCtesReadBy } from '../calc/params/index.ts';
import { calcScope, compileCalc, setEnv, type Report } from './columns.ts';
import {
    addSorts,
    placeDataSourceFilters,
    placeMemberFilters,
    placeSheetFilters,
    placeTableCalcFilters,
    type SortRequest,
} from './filters/index.ts';
import { quoteId } from './sql.ts';
import { relationBefore, type Cte, type QueryStages } from './stages.ts';
import type { CompileOptions, PostStep, QueryColumn } from './types.ts';

export interface StageContext {
    sheet: Sheet;
    dataSource: DataSource;
    parameters: Parameter[];
    options: CompileOptions;
    stages: QueryStages;
    columns: QueryColumn[];
    post: PostStep[];
    // Header levels sorted by a field (compiler/filters/sorting.ts)
    sorts: SortRequest[];
    report: Report;
    // The laid out sheet and the table calc pills found while laying it out (#23)
    layout: TableCalcStage['layout'];
    tableCalcs: TableCalcPlanner;
}

// Step 2: data source filters → dsf (#21)
export function addDataSourceFilters(context: StageContext) {
    placeDataSourceFilters(context);
}

// Step 3: context filters → ctx (#21)
// Step 5: dimension filters → dimf (#21)
// Step 7: measure filters → HAVING on marks (#21)
// One function for these sheet filters, because #21 places each filter by its stage.
export function addSheetFilters(context: StageContext) {
    placeSheetFilters(context);
}

// Step 4: FIXED LODs (#24), computed sets (#25), Top N and conditions (#21) → CTEs over ctx.
// Calc fields and sets are reported where their fields are read (columns.ts). FIXED LODs
// are planned with the row calcs that read them (addRowCalcs).
export function addFixedStage(context: StageContext) {
    placeMemberFilters(context);
}

// Row-level calcs (#22) and joined FIXED results (#24) → rows
// Every row-level calc a query column reads, directly or through a bin, group or set, becomes a column of
// the rows stage named by its id. Errors were reported when the column was made. Then every
// FIXED the query reads becomes a step 4 CTE joined into rows (src/calc/lod); it needs the
// row calcs in place to see which ones they read.
export function addRowCalcs(context: StageContext) {
    const { dataSource, parameters, stages, columns } = context;
    const added = new Set<string>();
    for (const column of columns) {
        let field: Field | undefined = column.field
            ? findField(dataSource, column.field)
            : undefined;
        // Bins, groups and sets of a calc read its column too
        while (field && 'of' in field && !added.has(field.id)) {
            added.add(field.id);
            field = findField(dataSource, field.of);
        }
        if (field?.source !== 'calc' || added.has(field.id)) continue;
        added.add(field.id);
        const calc = compileCalc(field, dataSource, parameters);
        // INCLUDE and EXCLUDE only exist after the dimension filters (addViewLod)
        if (calc.ok && calc.level !== 'aggregate' && calc.level !== 'viewLod') {
            stages.rowColumns.push(`${calc.sql} AS ${quoteId(field.id)}`);
        }
    }
    addFixedLods(lodContext(context));
}

// Step 6: INCLUDE / EXCLUDE LODs (#24) → CTEs over dimf, looked up into the marks
export function addViewLod(context: StageContext) {
    addViewLods(lodContext(context));
}

// What src/calc/lod needs to fill its stages
function lodContext(context: StageContext): LodStageContext {
    const { stages } = context;
    return {
        ...context,
        scope: calcScope(context.dataSource, context.parameters),
        relations: {
            fixed: () => relationBefore(stages, 'fixed'),
            view: () => relationBefore(stages, 'viewLod'),
        },
    };
}

// Sort by field (#21): CTEs over dimf, looked up into the marks
export { addSorts };

// Step 8: table calcs (#23) → post steps on the marks, plus TOTAL() joins after marks.
// compile() routed every table calc pill to the planner; now the layout is known, it works
// out the addressing of each one (src/calc/table-calcs).
export function addTableCalcs({ stages, columns, post, layout, tableCalcs }: StageContext) {
    tableCalcs.plan({ stages, columns, post, layout });
}

// Step 8: grand totals and subtotals, from a separate totals query (architecture.md §7.5).
// Leaving them out doesn't change any mark, so it's a warning.
export function addTotals({ sheet, report }: StageContext) {
    const { totals } = sheet;
    if (totals.rowGrandTotals || totals.columnGrandTotals) {
        report('warning', ['totals'], 'Grand totals are not drawn yet');
    }
    const shelves = ['columns', 'rows'] as const;
    for (const shelf of shelves) {
        sheet[shelf].forEach((pill, index) => {
            if (pill.subtotals) report('warning', [shelf, index], 'Subtotals are not drawn yet');
        });
    }
}

// Step 9: table calc filters (#21) → post steps that hide marks, after the table calcs
export function addTableCalcFilters(context: StageContext) {
    placeTableCalcFilters(context);
}

// Step 4: computed sets (#25). A condition or Top N set is a CTE over ctx with the members
// that pass; the set's TRUE/FALSE test reads it with EXISTS (src/calc/params/sets.ts). Runs
// last, so it sees every stage that reads a set: columns, calcs, filters and other sets.
export function addSetCtes({ dataSource, parameters, stages, report }: StageContext) {
    const readers = [
        ...stages.marks.select,
        ...stages.marks.having,
        ...stages.rowColumns,
        ...stages.rowJoins,
        ...stages.dimensionFilters,
        ...stages.fixed.map((cte) => cte.sql),
        ...stages.viewLod.map((cte) => cte.sql),
        ...stages.viewLodColumns,
        ...stages.final.ctes.map((cte) => cte.sql),
        ...stages.final.columns,
        ...stages.final.joins,
    ];
    const early = [...stages.dataSourceFilters, ...stages.contextFilters];
    for (const id of new Set(early.flatMap(setCtesReadBy))) {
        const name = findField(dataSource, id)?.name ?? id;
        report(
            'error',
            ['filters'],
            `Set "${name}" is computed after context filters, so it can't be one`,
        );
    }

    const env = setEnv(dataSource, parameters, [], true);
    const relation = relationBefore(stages, 'fixed');
    const ctes: Cte[] = [];
    const done = new Set<string>();
    // Depth first, so a set's CTE comes after the sets its condition reads
    function visit(id: string, path: string[]) {
        if (done.has(id)) return;
        const set = env.findSet(id);
        if (!set) {
            report('error', [], `Set "${id}" doesn't exist`);
            return;
        }
        if (path.includes(id)) {
            report('error', [], `Set "${set.name}" depends on itself`);
            return;
        }
        const body = setCteSql(set, relation, env);
        if (!body.ok) {
            report('error', [], body.error);
            done.add(id);
            return;
        }
        for (const inner of setCtesReadBy(body.value)) visit(inner, [...path, id]);
        done.add(id);
        ctes.push({ name: quoteId(setCteName(id)), sql: body.value });
    }
    for (const id of new Set(readers.flatMap(setCtesReadBy))) visit(id, []);
    // Before the other step 4 CTEs, which may filter on a set
    stages.fixed.unshift(...ctes);
}

// The stages in chain order. compile() runs every one of them.
export const stageExtensions = [
    addDataSourceFilters,
    addSheetFilters,
    addFixedStage,
    addRowCalcs,
    addViewLod,
    addSorts,
    addTableCalcs,
    addTotals,
    addTableCalcFilters,
    addSetCtes,
];
