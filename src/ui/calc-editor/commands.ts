// Store commands for the calc editor. Each one wraps a spec helper, so saving is one undo
// step and the new field shows up in the data pane like any other.
import { addCalculatedField, updateCalculatedField, type Id } from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';
import type { FieldShape } from './analyze.ts';

export interface CalcDraft {
    name: string;
    formula: string;
    shape: FieldShape;
}

export function createCalcCommand(dataSourceId: Id, draft: CalcDraft): Command {
    return {
        label: `Create ${draft.name}`,
        apply: (wb) =>
            addCalculatedField(wb, dataSourceId, {
                name: draft.name,
                formula: draft.formula,
                ...draft.shape,
            }),
    };
}

export function editCalcCommand(dataSourceId: Id, fieldId: Id, draft: CalcDraft): Command {
    return {
        label: `Edit ${draft.name}`,
        apply: (wb) =>
            updateCalculatedField(wb, dataSourceId, fieldId, {
                name: draft.name,
                formula: draft.formula,
                ...draft.shape,
            }),
    };
}
