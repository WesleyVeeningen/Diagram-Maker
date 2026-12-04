// Dashboard actions (#28): filter, highlight, change parameter, change set values, go to
// sheet and go to URL. The engine is pure; createActionRunner is the small stateful hook
// the editor and the viewer (#30) both drive. See README.md.
export type {
    ActionEvent,
    ActionMark,
    ActionOutcome,
    HighlightChange,
    HighlightMatch,
    HighlightState,
    MarkField,
    MarkKey,
    UrlOpen,
    UrlTarget,
} from './types.ts';
export {
    createActionRunner,
    type ActionRunner,
    type ActionRunnerOptions,
    type ApplyChange,
    type ClearSource,
} from './runner.ts';
export { actionsFor, KIND_ORDER, menuActions, runActions, sortActions } from './engine.ts';
export { describeMarks, markFields, type DrawnMark, type DrawnView } from './marks.ts';
export { highlightKeys, highlightMatch, NO_MATCH_KEY } from './highlight.ts';
export { actionFilterOf, mappedFields, runFilterAction, sourceSelection } from './filter.ts';
export { parameterValueOf, runParameterAction } from './parameter.ts';
export { allMembers, runSetAction, setDefinitionFor } from './set.ts';
export { buildUrl } from './url.ts';
export {
    ACTION_KINDS,
    actionProblem,
    dashboardSheets,
    deleteAction,
    freeActionName,
    newAction,
    saveAction,
    sheetDimensions,
    toggleUseAsFilter,
    filterFromSheetAction,
    type ActionKind,
} from './edit.ts';
export {
    createViewerActionRunner,
    type ViewerContextLike,
    type ViewerHostOptions,
    type ZoneEventLike,
} from './viewer.ts';
