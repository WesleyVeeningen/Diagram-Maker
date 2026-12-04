// Extension points: one function per stage that later issues own. compile() calls them in
// chain order, after it has filled the marks stage. For now each one reports the sheet
// features it would need, so a view that depends on them shows an error instead of
// quietly wrong numbers. The issue that owns a stage replaces the body of its function.
import {
    findField,
    type DataSource,
    type Field,
    type Parameter,
    type Sheet,
} from '../spec/index.ts';
import { compileCalc, type Path, type Report } from './columns.ts';
import { quoteId } from './sql.ts';
import type { QueryStages } from './stages.ts';
import type { PostStep, QueryColumn } from './types.ts';

export interface StageContext {
    sheet: Sheet;
    dataSource: DataSource;
    parameters: Parameter[];
    stages: QueryStages;
    columns: QueryColumn[];
    post: PostStep[];
    report: Report;
}

// Step 2: data source filters → dsf (#21)
export function addDataSourceFilters({ dataSource, report }: StageContext) {
    dataSource.dataSourceFilters.forEach((_, index) => {
        report(
            'error',
            ['dataSource', 'dataSourceFilters', index],
            'Data source filters are not supported yet',
        );
    });
}

// Step 3: context filters → ctx (#21)
// Step 5: dimension filters → dimf (#21)
// Step 7: measure filters → HAVING on marks (#21)
// Step 9: table calc filters → post step (#21)
// One function for all sheet filters, because #21 places each filter by its stage.
export function addSheetFilters({ sheet, report }: StageContext) {
    sheet.filters.forEach((filter, index) => {
        report('error', ['filters', index], `Filters are not supported yet (${filter.stage})`);
    });
}

// Step 4: FIXED LODs (#24), computed sets (#25), Top N (#21) → CTEs over ctx.
// Calc fields, sets and Top N are reported where their fields are read (columns.ts) and by
// addSheetFilters, so there is nothing left to check here yet.
export function addFixedStage(context: StageContext) {
    void context;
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

// The stages in chain order. compile() runs every one of them.
export const stageExtensions = [
    addDataSourceFilters,
    addSheetFilters,
    addFixedStage,
    addRowCalcs,
    addViewLod,
    addTableCalcs,
    addTotals,
];
