// ui module: the editor shell (#16), its store and the drag-and-drop rules.
export { EditorShell } from './shell/EditorShell.tsx';
export {
    createEditorStore,
    type Command,
    type EditorState,
    type EditorStore,
} from './store/editorStore.ts';
export type { History, HistoryEntry, Snapshot } from './store/history.ts';
export { canDrop, dropCommand, type DragItem, type DropTarget, type Verdict } from './dnd/rules.ts';
