// showme: chart suggestions for the selected fields, and the Automatic mark type.
// See docs/architecture.md §4.5 and docs/recon/vizql.md §3 and §6.
export { suggest, describe, BEST_BONUS, type Suggestion } from './suggest.ts';
export { autoMarkType, type ResolvedMarkType } from './autoMark.ts';
export { charts, type ChartDefinition, type ChartId, type Requirements } from './charts.ts';
