// The action runner: the small stateful hook the dashboard editor and the viewer (#30)
// share. It runs the pure engine, hands workbook changes to `apply` (the host's store),
// and keeps the highlight state, which is never part of the workbook.
import type { Action, Id, Workbook } from '../../spec/index.ts';
import { menuActions, runActions } from './engine.ts';
import type {
    ActionEvent,
    ActionOutcome,
    HighlightMatch,
    HighlightState,
    MarkField,
    UrlOpen,
} from './types.ts';

export interface ApplyChange {
    // For the undo history, like "Filter by region" or "Clear Filter by region"
    label: string;
    // Hover: view state only. The host shows the change but adds no undo step for it.
    transient: boolean;
    // The actions that changed the workbook
    actions: Id[];
}

export interface ActionRunnerOptions {
    getWorkbook(): Workbook;
    // Called once per event that changed the workbook, with the new workbook
    apply(workbook: Workbook, change: ApplyChange): void;
    // The full highlight state, per target sheet, whenever it changes
    highlight?(state: HighlightState): void;
    // Show a sheet or dashboard (go to sheet, filter targets on another dashboard)
    navigate?(target: Id): void;
    openUrl?(open: UrlOpen): void;
}

export interface ClearSource {
    dashboardId: Id;
    sheetId: Id;
    // Which trigger's actions to clear. Defaults to select (which also clears menu actions).
    kind?: 'select' | 'hover';
    // The source view's columns, so "exclude all" can write its filter before any selection
    fields?: MarkField[];
}

export interface ActionRunner {
    run(event: ActionEvent): ActionOutcome;
    // Same as running an event with no marks
    clear(source: ClearSource): ActionOutcome;
    // Menu actions to offer for a selection on this sheet
    menu(dashboardId: Id, sheetId: Id): Action[];
    readonly highlights: HighlightState;
    // Forget every highlight (the dashboard was closed or swapped)
    reset(): void;
}

const EMPTY: HighlightState = new Map();

export function createActionRunner(options: ActionRunnerOptions): ActionRunner {
    // Highlight per action: which sheets it targets and what stands out on them
    const active = new Map<Id, { targets: Id[]; match: HighlightMatch }>();
    let state: HighlightState = EMPTY;

    function publish(workbook: Workbook) {
        // Actions that were removed or edited away take their highlight with them
        const live = new Set(
            workbook.dashboards.flatMap((d) =>
                d.actions.filter((a) => a.kind === 'highlight').map((a) => a.id),
            ),
        );
        for (const id of active.keys()) if (!live.has(id)) active.delete(id);

        const next = new Map<Id, HighlightMatch[]>();
        for (const { targets, match } of active.values()) {
            for (const sheetId of targets) {
                const list = next.get(sheetId) ?? [];
                list.push(match);
                next.set(sheetId, list);
            }
        }
        state = next;
        options.highlight?.(state);
    }

    function run(event: ActionEvent): ActionOutcome {
        const workbook = options.getWorkbook();
        const outcome = runActions(event, workbook);

        if (outcome.workbook !== workbook) {
            options.apply(outcome.workbook, {
                label: outcome.label,
                transient: event.kind === 'hover',
                actions: outcome.changed,
            });
        }

        if (outcome.highlights.length > 0) {
            let changed = false;
            for (const { actionId, targets, match } of outcome.highlights) {
                const old = active.get(actionId);
                if (match) {
                    const same = old && JSON.stringify(old.match) === JSON.stringify(match);
                    if (!same) {
                        active.set(actionId, { targets, match });
                        changed = true;
                    }
                } else if (old) {
                    active.delete(actionId);
                    changed = true;
                }
            }
            if (changed) publish(outcome.workbook);
        }

        if (outcome.navigate) options.navigate?.(outcome.navigate);
        for (const open of outcome.urls) options.openUrl?.(open);
        return outcome;
    }

    return {
        run,
        clear: ({ dashboardId, sheetId, kind = 'select', fields = [] }) =>
            run({ kind, dashboardId, sheetId, fields, marks: [] }),
        menu(dashboardId, sheetId) {
            const dashboard = options.getWorkbook().dashboards.find((d) => d.id === dashboardId);
            return dashboard ? menuActions(dashboard, sheetId) : [];
        },
        get highlights() {
            return state;
        },
        reset() {
            if (active.size === 0) return;
            active.clear();
            state = EMPTY;
            options.highlight?.(state);
        },
    };
}
