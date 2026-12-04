// src/calc/table-calcs (#23): table calcs on the marks, after the query (architecture.md
// §7.4). plan.ts is the compile side, evaluate.ts runs the calcs in assemble().
export {
    defaultAddressing,
    resolveAddressing,
    sameDimension,
    type ResolvedAddressing,
    type ViewDimension,
} from './addressing.ts';
export { evaluateTableCalc, evaluateTableCalcs } from './evaluate.ts';
export { rank, type RankKind } from './functions.ts';
export {
    createTableCalcPlanner,
    viewDimensions,
    type TableCalcEnv,
    type TableCalcPlanner,
    type TableCalcStage,
} from './plan.ts';
export { quickCaption, quickExpression } from './quick.ts';
export type { Mark, OrderKey, ResolvedTableCalc, TcExpr } from './types.ts';
