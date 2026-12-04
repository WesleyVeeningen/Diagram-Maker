// Mark events from the charts on a dashboard, one stream for every zone. Dashboard
// actions (#28) subscribe here to turn a selection in one zone into filters or highlights
// on others. Ephemeral: never in the workbook or the undo history.
import type { MarkKey } from '../../render/index.ts';
import type { Id } from '../../spec/index.ts';

export interface ZoneMarkEvent {
    // select: a click or Escape changed the selection. hover: the pointer is on a mark (or
    // left the marks, with no keys).
    kind: 'select' | 'hover';
    dashboardId: Id;
    // The layout node of the zone; one sheet can sit on a dashboard more than once
    zoneId: Id;
    sheetId: Id;
    keys: MarkKey[];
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
