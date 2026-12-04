// src/compiler: our VizQL. compile() turns a sheet into SQL and a pane layout,
// assemble() lays out the rows that SQL returns. Both are pure.
export { compile } from './compile.ts';
export {
    assemble,
    compareText,
    compareValues,
    DEFAULT_MAX_PANES,
    type AssembleOptions,
} from './assemble.ts';
export { formatAlgebra, shelfAlgebra } from './algebra.ts';
export { literal, quoteId, SqlError } from './sql.ts';
export { emptyStages, relationBefore, renderSql, type Cte, type QueryStages } from './stages.ts';
export * from './types.ts';
export {
    dataSourcePredicates,
    extractFilterPredicates,
    fieldExpression,
    formatIso,
    parseIso,
    relativeDateRange,
    type MarkTest,
} from './filters/index.ts';
export { GROUPING_COLUMN, groupingMask, type TotalsStep } from './totals.ts';
