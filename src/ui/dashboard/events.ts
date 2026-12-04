// Mark events from the charts on a dashboard, one stream for every zone. Dashboard
// actions (#28) subscribe here to turn a selection in one zone into filters or highlights
// on others. Ephemeral: never in the workbook or the undo history.
import type {
    ActionMark,
    HighlightMatch,
    HighlightState,
    MarkField,
} from '../../dashboard/actions/index.ts';
import type { MarkKey } from '../../render/index.ts';
import type { Id } from '../../spec/index.ts';
import { createStore } from 'zustand/vanilla';

export interface ZoneMarkEvent {
    // select: a click or Escape changed the selection. hover: the pointer is on a mark (or
    // left the marks, with no keys).
    kind: 'select' | 'hover';
    dashboardId: Id;
    // The layout node of the zone; one sheet can sit on a dashboard more than once
    zoneId: Id;
    sheetId: Id;
    keys: MarkKey[];
    // The view's columns and the picked marks' values on them, for the action engine
    fields?: MarkField[];
    marks?: ActionMark[];
    // Where the pointer was, in client pixels: the action menu opens there
    point?: { x: number; y: number };
}

type Listener = (event: ZoneMarkEvent) => void;

const listeners = new Set<Listener>();
// Last selection per dashboard and zone
const selections = new Map<string, MarkKey[]>();

// Returns a function that stops listening
export function onZoneMarkEvent(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function emitZoneMarkEvent(event: ZoneMarkEvent) {
    if (event.kind === 'select') {
        selections.set(`${event.dashboardId}/${event.zoneId}`, event.keys);
    }
    for (const listener of listeners) listener(event);
}

export function zoneSelection(dashboardId: Id, zoneId: Id): MarkKey[] {
    return selections.get(`${dashboardId}/${zoneId}`) ?? [];
}

// What dashboard actions do to the charts that isn't in the workbook: the highlight per
// target sheet, and the selections to put back after an undo or redo changed what the
// action filters hold (per source sheet; null clears it). Charts apply a sync once.
export interface ZoneActionState {
    highlights: HighlightState;
    selectionSync: { n: number; matches: ReadonlyMap<Id, HighlightMatch | null> };
}

export const zoneActionState = createStore<ZoneActionState>(() => ({
    highlights: new Map(),
    selectionSync: { n: 0, matches: new Map() },
}));

export function syncZoneSelections(
    dashboardId: Id,
    matches: ReadonlyMap<Id, HighlightMatch | null>,
) {
    for (const key of [...selections.keys()])
        if (key.startsWith(`${dashboardId}/`)) selections.delete(key);
    zoneActionState.setState((s) => ({
        selectionSync: { n: s.selectionSync.n + 1, matches },
    }));
}
