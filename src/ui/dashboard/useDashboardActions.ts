// Runs the dashboard's actions (#28) in the editor. Zone mark events go to the action
// runner; what it changes goes through the editor store:
// - Select and menu actions dispatch one command each, so undo takes a filter, parameter
//   or set change back, like any other edit.
// - Hover actions are view state: the store shows the change without an undo step, the
//   way hovering never lands in the history. Before a click is recorded the hover change
//   is taken off, and put back after, so no undo snapshot ever holds it.
// - Highlights never touch the workbook; zones read them from zoneActionState.
// - After an undo or redo (and when the dashboard opens), source charts get back the
//   selection their action filters stand for.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
    createActionRunner,
    sourceSelection,
    type ActionEvent,
    type ActionRunner,
    type HighlightMatch,
} from '../../dashboard/actions/index.ts';
import type { Action, Id, Workbook } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { onZoneMarkEvent, syncZoneSelections, zoneActionState } from './events.ts';

export interface ActionMenuState {
    point: { x: number; y: number };
    actions: Action[];
    event: ActionEvent;
}

// The filters this dashboard's actions wrote, as one comparable string
function actionFilters(workbook: Workbook, dashboardId: Id): string {
    const ids = new Set(
        workbook.dashboards.find((d) => d.id === dashboardId)?.actions.map((a) => a.id) ?? [],
    );
    return JSON.stringify(
        workbook.sheets.map((s) => s.filters.filter((f) => f.origin && ids.has(f.origin.actionId))),
    );
}

// Per source sheet on the dashboard, the selection its filters stand for
function selectionsOf(workbook: Workbook, dashboardId: Id): Map<Id, HighlightMatch | null> {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    const sources = new Set(dashboard?.actions.flatMap((a) => a.sources) ?? []);
    return new Map([...sources].map((id) => [id, sourceSelection(workbook, dashboardId, id)]));
}

export function useDashboardActions(dashboardId: Id): {
    runner: ActionRunner;
    menu: ActionMenuState | null;
    closeMenu(): void;
} {
    const store = useEditorStore();
    const [menu, setMenu] = useState<ActionMenuState | null>(null);
    // The current hover: the workbook before it changed anything, the workbook it made,
    // and the event, to run again after a click is recorded
    const hover = useRef<{ base: Workbook; after: Workbook; event: ActionEvent } | null>(null);

    const runner = useMemo(
        () =>
            createActionRunner({
                getWorkbook: () => store.getState().workbook,
                apply(next, change) {
                    if (change.transient) {
                        store.setState({ workbook: next });
                        return;
                    }
                    store.getState().dispatch({ label: change.label, apply: () => next });
                },
                highlight: (highlights) => zoneActionState.setState({ highlights }),
                navigate: (id) => store.getState().setActive(id),
                openUrl: ({ href }) => {
                    // The editor never leaves the page, so "same tab" opens a new one too
                    window.open(href, '_blank', 'noopener,noreferrer');
                },
            }),
        [store],
    );

    useEffect(() => {
        // Runs an event that may be recorded with the hover change taken off first
        function recorded(run: () => void) {
            const current = hover.current;
            // Only when the store still holds exactly what the hover made: anything else
            // changed since is never undone here
            const reverting =
                current &&
                current.after !== current.base &&
                store.getState().workbook === current.after;
            if (reverting) store.setState({ workbook: current.base });
            run();
            if (!current) return;
            // The pointer is still on that mark: show its hover change again, unrecorded
            hoverRun(current.event, store.getState().workbook);
        }

        function hoverRun(event: ActionEvent, base: Workbook) {
            runner.run(event);
            hover.current = { base, after: store.getState().workbook, event };
        }

        const stop = onZoneMarkEvent((zone) => {
            if (zone.dashboardId !== dashboardId || !zone.fields || !zone.marks) return;
            const event: ActionEvent = {
                kind: zone.kind,
                dashboardId,
                sheetId: zone.sheetId,
                fields: zone.fields,
                marks: zone.marks,
            };

            if (zone.kind === 'hover') {
                // Pointer left the marks: the hover actions clear, as their own setting says
                if (event.marks.length === 0) {
                    hover.current = null;
                    runner.run(event);
                    return;
                }
                // Still on the same hover's workbook: keep its base, else start from now
                const current = hover.current;
                const base =
                    current && store.getState().workbook === current.after
                        ? current.base
                        : store.getState().workbook;
                hoverRun(event, base);
                return;
            }

            recorded(() => runner.run(event));
            const actions = event.marks.length ? runner.menu(dashboardId, zone.sheetId) : [];
            setMenu(actions.length && zone.point ? { point: zone.point, actions, event } : null);
        });

        // Undo or redo changed what the action filters hold: the selections follow, and
        // highlights from the old selections go
        const unsubscribe = store.subscribe((state, prev) => {
            // Two undos in a row can share a label: the history moving is the signal
            if (state.workbook === prev.workbook || state.history === prev.history) return;
            if (!/^(Undo|Redo) /.test(state.lastChange ?? '')) return;
            hover.current = null;
            if (
                actionFilters(state.workbook, dashboardId) !==
                actionFilters(prev.workbook, dashboardId)
            ) {
                runner.reset();
                syncZoneSelections(dashboardId, selectionsOf(state.workbook, dashboardId));
                setMenu(null);
            }
        });

        // A dashboard that opens with action filters shows the selections behind them
        syncZoneSelections(dashboardId, selectionsOf(store.getState().workbook, dashboardId));

        return () => {
            stop();
            unsubscribe();
            runner.reset();
            zoneActionState.setState({ highlights: new Map() });
        };
    }, [dashboardId, runner, store]);

    return { runner, menu, closeMenu: () => setMenu(null) };
}
