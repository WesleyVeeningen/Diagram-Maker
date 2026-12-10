// The action engine: one event on a sheet's marks in, the workbook change, highlights,
// navigation and links out. Pure. Actions run in a fixed order (dashboards-sharing.md
// §2.2): parameter, set, filter, go to sheet, highlight, URL, and by name within a kind,
// so a parameter action has changed the workbook before a filter action reads it.
import { compareText } from '../../compiler/assemble.ts';
import type { Action, Dashboard, Workbook } from '../../spec/index.ts';
import { runFilterAction } from './filter.ts';
import { highlightMatch } from './highlight.ts';
import { runParameterAction } from './parameter.ts';
import { runSetAction } from './set.ts';
import type { ActionEvent, ActionOutcome, HighlightChange, UrlOpen } from './types.ts';
import { buildUrl } from './url.ts';

export const KIND_ORDER: Action['kind'][] = [
    'parameter',
    'set',
    'filter',
    'goToSheet',
    'highlight',
    'url',
];

export function sortActions(actions: readonly Action[]): Action[] {
    return [...actions].sort(
        (a, b) =>
            KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
            // Code-point order, not localeCompare: that follows the machine's locale
            compareText(a.name, b.name) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

// The actions an event runs. Clearing a selection also clears what menu actions did.
export function actionsFor(dashboard: Dashboard, event: ActionEvent): Action[] {
    const cleared = event.marks.length === 0;
    return sortActions(
        dashboard.actions.filter((action) => {
            if (!action.sources.includes(event.sheetId)) return false;
            if (event.kind === 'menu') return action.id === event.actionId;
            if (event.kind === 'select' && cleared)
                return action.runOn === 'select' || action.runOn === 'menu';
            return action.runOn === event.kind;
        }),
    );
}

// The actions offered in the menu of a selection on this sheet
export function menuActions(dashboard: Dashboard, sheetId: string): Action[] {
    return sortActions(
        dashboard.actions.filter((a) => a.runOn === 'menu' && a.sources.includes(sheetId)),
    );
}

function labelOf(names: string[], cleared: boolean): string {
    if (names.length === 0) return '';
    const what = names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
    return cleared ? `Clear ${what}` : what;
}

export function runActions(event: ActionEvent, workbook: Workbook): ActionOutcome {
    const dashboard = workbook.dashboards.find((d) => d.id === event.dashboardId);
    const outcome: ActionOutcome = {
        workbook,
        label: '',
        changed: [],
        highlights: [],
        urls: [],
    };
    if (!dashboard) return outcome;

    const cleared = event.marks.length === 0;
    const names: string[] = [];
    const highlights: HighlightChange[] = [];
    const urls: UrlOpen[] = [];
    let next = workbook;
    let navigate: string | undefined;

    for (const action of actionsFor(dashboard, event)) {
        const before = next;
        switch (action.kind) {
            case 'parameter':
                next = runParameterAction(next, action, event);
                break;
            case 'set':
                next = runSetAction(next, action, event);
                break;
            case 'filter':
                next = runFilterAction(next, action, event);
                // Targets on another dashboard: go there to see them
                if (!cleared && action.targetDashboard && action.targetDashboard !== dashboard.id)
                    navigate ??= action.targetDashboard;
                break;
            case 'goToSheet':
                if (!cleared) navigate ??= action.target;
                break;
            case 'highlight':
                highlights.push({
                    actionId: action.id,
                    targets: action.targets,
                    match: highlightMatch(action, event),
                });
                break;
            case 'url': {
                const href = buildUrl(next, action, event);
                if (href) urls.push({ actionId: action.id, href, target: action.target });
                break;
            }
        }
        if (next !== before) {
            outcome.changed.push(action.id);
            names.push(action.name);
        }
    }

    return {
        ...outcome,
        workbook: next,
        label: labelOf(names, cleared),
        highlights,
        urls,
        ...(navigate ? { navigate } : {}),
    };
}
