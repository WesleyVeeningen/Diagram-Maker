// The editor's state: the workbook spec, the sheet on screen and the undo history.
// Built on zustand/vanilla and imports nothing from React, so it works outside the editor too.
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Id, Workbook } from '../../spec/index.ts';
import { emptyHistory, record, redoStep, undoStep, type History } from './history.ts';

// One user action. apply() is always built from the pure helpers in src/spec.
export interface Command {
    // "Add Region to Rows", shown in the undo tooltip
    label: string;
    // Same key within 500 ms makes one undo step (slider drags, typing)
    mergeKey?: string;
    apply(workbook: Workbook): Workbook;
    // The sheet to show afterwards, like the new tab after "Add sheet"
    select?(workbook: Workbook): Id | undefined;
}

export interface EditorState {
    // The only state that gets saved
    workbook: Workbook;
    // Sheet or dashboard on screen. Not a step of its own, but undo brings it back.
    activeId: Id;
    history: History;
    // Label of the last change, undo or redo, for the status bar
    lastChange?: string;
    // Run a command. Returns false when it changed nothing (no undo step is added).
    dispatch(command: Command): boolean;
    undo(): void;
    redo(): void;
    setActive(id: Id): void;
}

export type EditorStore = StoreApi<EditorState>;

export interface EditorStoreOptions {
    activeId?: Id;
    // Injectable clock for tests of merged steps
    now?: () => number;
}

export function createEditorStore(
    workbook: Workbook,
    options: EditorStoreOptions = {},
): EditorStore {
    const now = options.now ?? Date.now;

    return createStore<EditorState>()((set, get) => ({
        workbook,
        activeId: options.activeId ?? workbook.order[0] ?? '',
        history: emptyHistory(),

        dispatch(command) {
            const { workbook: before, activeId, history } = get();
            const after = command.apply(before);
            // A helper that changes nothing returns the very same object: no undo step
            if (after === before) return false;

            // Keep the active sheet when it still exists, otherwise fall back to the first tab
            const wanted = command.select?.(after) ?? activeId;
            const nextActive = after.order.includes(wanted) ? wanted : (after.order[0] ?? '');
            const entry = {
                label: command.label,
                mergeKey: command.mergeKey,
                at: now(),
                before: { workbook: before, activeId },
                after: { workbook: after, activeId: nextActive },
            };
            set({
                workbook: after,
                activeId: nextActive,
                history: record(history, entry),
                lastChange: command.label,
            });
            return true;
        },

        undo() {
            const step = undoStep(get().history);
            if (!step) return;
            set({
                workbook: step.snapshot.workbook,
                activeId: step.snapshot.activeId,
                history: step.history,
                lastChange: `Undo ${step.entry.label}`,
            });
        },

        redo() {
            const step = redoStep(get().history);
            if (!step) return;
            set({
                workbook: step.snapshot.workbook,
                activeId: step.snapshot.activeId,
                history: step.history,
                lastChange: `Redo ${step.entry.label}`,
            });
        },

        setActive(id) {
            if (id === get().activeId || !get().workbook.order.includes(id)) return;
            set({ activeId: id });
        },
    }));
}
