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
import { compileCalc, type Path, type Report } from './columns.ts';
import {
    addSorts,
    placeDataSourceFilters,
    placeMemberFilters,
    placeSheetFilters,
    placeTableCalcFilters,
    type SortRequest,
} from './filters/index.ts';
import { quoteId } from './sql.ts';
import type { QueryStages } from './stages.ts';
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
// Calc fields and sets are reported where their fields are read (columns.ts).
export function addFixedStage(context: StageContext) {
    placeMemberFilters(context);
}

// Row-level calcs (#22) and joined FIXED results (#24) → rows
// Every row-level calc a query column reads, directly or through a bin, becomes a column of
// the rows stage named by its id. Errors were reported when the column was made.
export function addRowCalcs({ dataSource, parameters, stages, columns }: StageContext) {
    const added = new Set<string>();
    for (const column of columns) {
        let field: Field | undefined = column.field
            ? findField(dataSource, column.field)
            : undefined;
        while (field?.source === 'bin' && !added.has(field.id)) {
            added.add(field.id);
            field = findField(dataSource, field.of);
        }
        if (field?.source !== 'calc' || added.has(field.id)) continue;
        added.add(field.id);
        const calc = compileCalc(field, dataSource, parameters);
        if (calc.ok && calc.level !== 'aggregate') {
            stages.rowColumns.push(`${calc.sql} AS ${quoteId(field.id)}`);
        }
    }
}

// Step 6: INCLUDE / EXCLUDE LODs (#24) → CTEs over dimf, joined into marks
export function addViewLod(context: StageContext) {
    void context;
}

// Sort by field (#21): CTEs over dimf, looked up into the marks
export { addSorts };

// Step 8: table calcs (#23) → post steps on the marks
export function addTableCalcs({ sheet, report }: StageContext) {
    const shelves = ['columns', 'rows', 'pages', 'measureValues'] as const;
    for (const shelf of shelves) {
        sheet[shelf].forEach((pill, index) => {
            if (pill.tableCalc) reportTableCalc(report, [shelf, index]);
        });
    }
    sheet.layers.forEach((layer, layerIndex) => {
        for (const [encoding, value] of Object.entries(layer.encodings)) {
            const pills = Array.isArray(value) ? value : value ? [value] : [];
            pills.forEach((pill, index) => {
                if (pill.tableCalc) {
                    reportTableCalc(report, ['layers', layerIndex, 'encodings', encoding, index]);
                }
            });
        }
    });
}

function reportTableCalc(report: Report, path: Path) {
    report('error', path, 'Table calculations are not supported yet');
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
];
