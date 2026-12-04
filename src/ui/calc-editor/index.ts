// src/ui/calc-editor (#22): the calculated field dialog, and what it is built from
export { CalcEditorDialog, type CalcEditorDialogProps } from './CalcEditorDialog.tsx';
export { useCalcEditor } from './useCalcEditor.tsx';
export { analyzeFormula, fieldShape, type Analysis, type FieldShape } from './analyze.ts';
export {
    completionsAt,
    applyCompletion,
    type Completion,
    type CompletionList,
} from './complete.ts';
export { highlight, type Segment, type SegmentKind } from './highlight.ts';
export { createCalcCommand, editCalcCommand, type CalcDraft } from './commands.ts';
