// src/calc/sql (#22): a checked calc → one DuckDB SQL expression, for row-level and
// aggregate calcs. An LOD expression becomes a column that src/calc/lod (#24) joins in.
// Table calcs run on the marks (src/calc/table-calcs, #23), which compiles their aggregate
// parts here.
export {
    calcFieldToSql,
    checkEnv,
    exprToSql,
    formulaToSql,
    MAX_SQL_LENGTH,
    readColumn,
    toSql,
    type NodeTranslator,
    type SqlResult,
    type SqlScope,
} from './toSql.ts';
export { sqlFunctionNames } from './functions.ts';
export type { WeekStart } from './dates.ts';
