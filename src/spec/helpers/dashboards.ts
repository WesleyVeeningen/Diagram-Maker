// Dashboard helpers. Layout editing (dropping tiles, resizing) lives in src/dashboard/layout
// (#27); these cover creating dashboards, actions and keeping references valid.
import type { Id } from '../common.ts';
import type { Action, Dashboard, DashboardItem, DashboardSize, LayoutNode } from '../dashboard.ts';
import { dashboardIds, nextId } from '../ids.ts';
import type { Workbook } from '../workbook.ts';
import { getDashboard, SpecError, updateDashboard, type WithOptionalId } from './internal.ts';

export interface NewDashboard {
    id?: Id;
    name?: string;
    size?: DashboardSize;
}

// A dashboard with an empty vertical container as its tiled root, added to the tab order
export function addDashboard(workbook: Workbook, options: NewDashboard = {}): Workbook {
    const taken = [...workbook.sheets, ...workbook.dashboards, ...(workbook.stories ?? [])].map(
        (item) => item.id,
    );
    const id = options.id ?? nextId('dashboard', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used`);

    const dashboard: Dashboard = {
        id,
        name: options.name ?? `Dashboard ${workbook.dashboards.length + 1}`,
        size: options.size ?? { mode: 'automatic' },
        root: {
            id: 'n1',
            type: 'container',
            direction: 'vertical',
            distributeEvenly: false,
            children: [],
        },
        floating: [],
        actions: [],
    };
    return {
        ...workbook,
        dashboards: [...workbook.dashboards, dashboard],
        order: [...workbook.order, id],
    };
}

// Action without an id; one is made up when it isn't given
export type NewAction = WithOptionalId<Action>;

export function addAction(workbook: Workbook, dashboardId: Id, action: NewAction): Workbook {
    const dashboard = getDashboard(workbook, dashboardId);
    const taken = dashboardIds(dashboard);
    const id = action.id ?? nextId('action', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used on "${dashboardId}"`);
    const added = { ...action, id } as Action;
    return updateDashboard(workbook, dashboardId, (d) => ({
        ...d,
        actions: [...d.actions, added],
    }));
}

export function removeAction(workbook: Workbook, dashboardId: Id, actionId: Id): Workbook {
    const dashboard = getDashboard(workbook, dashboardId);
    if (!dashboard.actions.some((action) => action.id === actionId)) {
        throw new SpecError(`Unknown action "${actionId}" on "${dashboardId}"`);
    }
    // Filters the action wrote on its targets go with it
    const withoutAction = updateDashboard(workbook, dashboardId, (d) => ({
        ...d,
        actions: d.actions.filter((action) => action.id !== actionId),
    }));
    return removeActionFilters(withoutAction, actionId);
}

// Drop every sheet filter written by these actions
export function removeActionFilters(workbook: Workbook, ...actionIds: Id[]): Workbook {
    let changed = false;
    const sheets = workbook.sheets.map((sheet) => {
        const filters = sheet.filters.filter(
            (filter) => !filter.origin || !actionIds.includes(filter.origin.actionId),
        );
        if (filters.length === sheet.filters.length) return sheet;
        changed = true;
        return { ...sheet, filters };
    });
    return changed ? { ...workbook, sheets } : workbook;
}

// Remove matching items from a layout tree. Containers left empty are removed too, except
// the root. Returns the same node when nothing matched.
function pruneLayout(
    node: LayoutNode,
    remove: (item: DashboardItem) => boolean,
): LayoutNode | null {
    if (node.type === 'item') return remove(node.item) ? null : node;

    let changed = false;
    const children: LayoutNode[] = [];
    for (const child of node.children) {
        const next = pruneLayout(child, remove);
        if (next !== child) changed = true;
        if (next) children.push(next);
    }
    if (!changed) return node;
    if (children.length === 0) return null;
    return { ...node, children };
}

// Remove every tile (tiled or floating) whose item matches, on every dashboard
export function removeDashboardItems(
    workbook: Workbook,
    remove: (item: DashboardItem) => boolean,
): Workbook {
    let changed = false;
    const dashboards = workbook.dashboards.map((dashboard) => {
        const pruned = pruneLayout(dashboard.root, remove);
        // Keep an empty root container rather than no root at all
        const root =
            pruned ??
            (dashboard.root.type === 'container' ? { ...dashboard.root, children: [] } : null);
        const floating = dashboard.floating.flatMap((floating) => {
            const node = pruneLayout(floating.node, remove);
            if (node === floating.node) return [floating];
            return node ? [{ ...floating, node }] : [];
        });
        const floatingChanged =
            floating.length !== dashboard.floating.length ||
            floating.some((f, i) => f !== dashboard.floating[i]);

        if (root === dashboard.root && !floatingChanged) return dashboard;
        changed = true;
        const emptyRoot: LayoutNode = {
            id: dashboard.root.id,
            type: 'container',
            direction: 'vertical',
            distributeEvenly: false,
            children: [],
        };
        return {
            ...dashboard,
            root: root ?? emptyRoot,
            floating: floatingChanged ? floating : dashboard.floating,
        };
    });
    return changed ? { ...workbook, dashboards } : workbook;
}
