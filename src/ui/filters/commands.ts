// Filter commands for the dialog and the quick filters. Each one wraps a spec helper, so
// every change is one undo step (slider drags and typing merge into one).
import {
    removeFilter,
    setFilterCondition,
    setFilterStage,
    type FilterCondition,
    type FilterStage,
    type Id,
} from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';

// `live` changes come from a control that fires while the user is still moving it (a slider,
// a text box): they merge into one undo step per filter
export function conditionCommand(
    sheetId: Id,
    filterId: Id,
    title: string,
    condition: FilterCondition,
    live = false,
): Command {
    return {
        label: `Filter ${title}`,
        mergeKey: live ? `filter:${sheetId}:${filterId}` : undefined,
        apply: (wb) => setFilterCondition(wb, sheetId, filterId, condition),
    };
}

export function stageCommand(
    sheetId: Id,
    filterId: Id,
    title: string,
    stage: FilterStage,
): Command {
    const label = stage === 'context' ? `Add ${title} to context` : `Remove ${title} from context`;
    return { label, apply: (wb) => setFilterStage(wb, sheetId, filterId, stage) };
}

export function removeFilterCommand(sheetId: Id, filterId: Id, title: string): Command {
    return {
        label: `Remove filter on ${title}`,
        apply: (wb) => removeFilter(wb, sheetId, filterId),
    };
}

// The dialog's OK: the condition and the stage in one undo step
export function editFilterCommand(
    sheetId: Id,
    filterId: Id,
    title: string,
    condition: FilterCondition,
    stage: FilterStage,
): Command {
    return {
        label: `Filter ${title}`,
        apply: (wb) =>
            setFilterStage(
                setFilterCondition(wb, sheetId, filterId, condition),
                sheetId,
                filterId,
                stage,
            ),
    };
}
