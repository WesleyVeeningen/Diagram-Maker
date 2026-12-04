// Undo history as a stack of snapshots. Framework-free, so the viewer (#30) can reuse it.
// Every step keeps the workbook before and after a command. The spec helpers share the
// parts that didn't change, so a snapshot costs about as much as what changed.
import type { Id, Workbook } from '../../spec/index.ts';

// What undo puts back: the workbook and the sheet it happened on
export interface Snapshot {
    workbook: Workbook;
    activeId: Id;
}

export interface HistoryEntry {
    // Shown in the undo button tooltip, like "Add Region to Rows"
    label: string;
    mergeKey?: string;
    // When the step was recorded (ms), for merging fast repeated edits
    at: number;
    before: Snapshot;
    after: Snapshot;
}

export interface History {
    past: HistoryEntry[];
    future: HistoryEntry[];
}

// Steps with the same mergeKey within this window become one undo step
export const MERGE_WINDOW_MS = 500;

export function emptyHistory(): History {
    return { past: [], future: [] };
}

// Add a step. A new step clears the redo stack.
export function record(history: History, entry: HistoryEntry): History {
    const last = history.past[history.past.length - 1];
    const merges =
        last !== undefined &&
        entry.mergeKey !== undefined &&
        last.mergeKey === entry.mergeKey &&
        entry.at - last.at <= MERGE_WINDOW_MS;

    if (merges) {
        // Keep the oldest "before", take the newest "after"
        const merged: HistoryEntry = { ...entry, before: last.before };
        return { past: [...history.past.slice(0, -1), merged], future: [] };
    }
    return { past: [...history.past, entry], future: [] };
}

// Step back. Returns undefined when there is nothing to undo.
export function undoStep(
    history: History,
): { history: History; snapshot: Snapshot; entry: HistoryEntry } | undefined {
    const entry = history.past[history.past.length - 1];
    if (!entry) return undefined;
    return {
        history: { past: history.past.slice(0, -1), future: [entry, ...history.future] },
        snapshot: entry.before,
        entry,
    };
}

// Step forward again. Returns undefined when there is nothing to redo.
export function redoStep(
    history: History,
): { history: History; snapshot: Snapshot; entry: HistoryEntry } | undefined {
    const entry = history.future[0];
    if (!entry) return undefined;
    return {
        history: { past: [...history.past, entry], future: history.future.slice(1) },
        snapshot: entry.after,
        entry,
    };
}
