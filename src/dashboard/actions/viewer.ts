// The read-only viewer's action hook (#30, src/viewer/actions.ts) on top of the runner.
// Typed by shape, so this folder doesn't import the UI: the viewer's context and its zone
// mark events fit these interfaces as they are. Plugged in with one line:
//
//   setViewerActions((context) => createViewerActionRunner(context, { highlight, openUrl }))
import type { Id, Workbook } from '../../spec/index.ts';
import { createActionRunner, type ActionRunner } from './runner.ts';
import type { ActionMark, HighlightState, MarkField, UrlOpen } from './types.ts';

export interface ViewerContextLike {
    dashboard: { id: Id };
    getWorkbook(): Workbook;
    // The viewer's store dispatch: one command per change
    apply(command: {
        label: string;
        mergeKey?: string;
        apply(workbook: Workbook): Workbook;
    }): boolean;
    navigate(id: Id): void;
}

// A zone mark event (src/ui/dashboard/events.ts). Events without fields come from a chart
// that hasn't drawn yet, and are skipped.
export interface ZoneEventLike {
    kind: 'select' | 'hover';
    dashboardId: Id;
    sheetId: Id;
    fields?: MarkField[];
    marks?: ActionMark[];
}

export interface ViewerHostOptions {
    // Where highlight state goes; the charts read it back (src/ui/dashboard/zoneActions.ts)
    highlight?(state: HighlightState): void;
    openUrl?(open: UrlOpen): void;
}

export function createViewerActionRunner(
    context: ViewerContextLike,
    host: ViewerHostOptions = {},
): { run(event: ZoneEventLike): void; runner: ActionRunner } {
    const dashboardId = context.dashboard.id;
    const runner = createActionRunner({
        getWorkbook: context.getWorkbook,
        apply(next, change) {
            // The viewer has no other way to show a change than a command. Hover changes
            // share a merge key, so a sweep across the marks stays one step.
            context.apply({
                label: change.label,
                ...(change.transient ? { mergeKey: `hover-action:${dashboardId}` } : {}),
                apply: () => next,
            });
        },
        highlight: host.highlight,
        navigate: (id) => context.navigate(id),
        openUrl: host.openUrl,
    });
    // A dashboard that mounts starts without the highlights of one shown before it
    host.highlight?.(new Map());
    return {
        runner,
        run(event) {
            if (event.dashboardId !== dashboardId || !event.fields || !event.marks) return;
            runner.run({
                kind: event.kind,
                dashboardId,
                sheetId: event.sheetId,
                fields: event.fields,
                marks: event.marks,
            });
        },
    };
}
