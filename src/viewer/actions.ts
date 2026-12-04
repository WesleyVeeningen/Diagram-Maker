// Dashboard actions in the viewer: a thin adapter. Selection events go in; workbook changes
// and highlights come out. The viewer doesn't know what actions do: dashboard actions
// (#28) plug a runner in with setViewerActions, built on the context below, roughly
//
//   setViewerActions((context) => createActionRunner(context))
//
// Each dashboard on screen gets its own runner, made when it mounts. Without a plugged-in
// runner, marks can still be selected and nothing else happens.
//
// The viewer's charts also emit to the shared zone mark stream (src/ui/dashboard/events.ts),
// the same one the dashboard editor's charts use; that's where the events come from.
import type { MarkKey } from '../render/index.ts';
import type { Dashboard, Id, Workbook } from '../spec/index.ts';
import type { ZoneMarkEvent } from '../ui/dashboard/events.ts';
import type { Command } from '../ui/store/editorStore.ts';

export interface ViewerActionContext {
    dashboard: Dashboard;
    // The viewer's workbook as it is now, filters and parameters included
    getWorkbook(): Workbook;
    // Change the viewer's workbook (an action filter, a parameter, a set). Never saved: the
    // viewer has nothing to save to. Reset in the top bar puts the file's workbook back.
    apply(command: Command): boolean;
    // Dim every mark but `keys` in each zone of this dashboard that shows `sheetId`. No keys
    // clears the highlight.
    highlight(sheetId: Id, keys: MarkKey[]): void;
    // Show another sheet or dashboard (go to sheet, a filter action's target dashboard)
    navigate(id: Id): void;
}

export interface ViewerActionRunner {
    run(event: ZoneMarkEvent): void;
}

export type ViewerActionsFactory = (context: ViewerActionContext) => ViewerActionRunner;

let factory: ViewerActionsFactory | undefined;

// Plug dashboard actions into the viewer. Returns a function that unplugs them. Dashboards
// already on screen pick up the change the next time they mount.
export function setViewerActions(next: ViewerActionsFactory): () => void {
    factory = next;
    return () => {
        if (factory === next) factory = undefined;
    };
}

// The runner for one dashboard on screen. It only sees that dashboard's events, and an
// action that throws never takes the dashboard down.
export function createViewerActions(context: ViewerActionContext): ViewerActionRunner {
    const runner = factory?.(context);
    return {
        run(event) {
            if (!runner || event.dashboardId !== context.dashboard.id) return;
            try {
                runner.run(event);
            } catch (error) {
                console.error('A dashboard action failed:', error);
            }
        },
    };
}
