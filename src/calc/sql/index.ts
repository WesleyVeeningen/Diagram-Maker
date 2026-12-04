// src/calc/sql (#22): a checked calc → one DuckDB SQL expression, for row-level and
// aggregate calcs. LOD expressions (#24) and table calcs (#23) are reported as not
// supported yet.
export {
    calcFieldToSql,
    formulaToSql,
    MAX_SQL_LENGTH,
    readColumn,
    toSql,
    type SqlResult,
    type SqlScope,
} from './toSql.ts';
export { sqlFunctionNames } from './functions.ts';
export type { WeekStart } from './dates.ts';
