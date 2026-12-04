// Undoable commands for dashboards and the tab bar. Each wraps a pure helper from src/spec
// or src/dashboard, so undo is just the snapshot before.
import { removeDashboard, renameDashboard, updateDashboardIn } from '../../dashboard/index.ts';
import {
    addDashboard,
    removeSheet,
    renameSheet,
    type Dashboard,
    type Id,
    type Workbook,
} from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';

export function addDashboardCommand(): Command {
    return {
        label: 'New dashboard',
        apply: (wb) => addDashboard(wb),
        select: (wb) => wb.order[wb.order.length - 1],
    };
}

export function isDashboard(workbook: Workbook, id: Id): boolean {
    return workbook.dashboards.some((d) => d.id === id);
}

export function tabName(workbook: Workbook, id: Id): string {
    const tab =
        workbook.sheets.find((s) => s.id === id) ??
        workbook.dashboards.find((d) => d.id === id) ??
        workbook.stories?.find((s) => s.id === id);
    return tab?.name ?? id;
}

export function renameTabCommand(id: Id, name: string): Command {
    return {
        label: `Rename to ${name}`,
        apply: (wb) =>
            isDashboard(wb, id) ? renameDashboard(wb, id, name) : renameSheet(wb, id, name),
    };
}

// A workbook keeps at least one sheet, like Tableau
export function canRemoveTab(workbook: Workbook, id: Id): boolean {
    return isDashboard(workbook, id) || workbook.sheets.length > 1;
}

export function removeTabCommand(workbook: Workbook, id: Id): Command {
    const name = tabName(workbook, id);
    return {
        label: `Delete ${name}`,
        apply: (wb) => (isDashboard(wb, id) ? removeDashboard(wb, id) : removeSheet(wb, id)),
        // The tab next to it, rather than jumping back to the first one
        select: (wb) => {
            const at = workbook.order.indexOf(id);
            return wb.order[Math.min(at, wb.order.length - 1)];
        },
    };
}

// Any layout edit on one dashboard
export function dashboardCommand(
    dashboardId: Id,
    label: string,
    update: (dashboard: Dashboard) => Dashboard,
    mergeKey?: string,
): Command {
    return {
        label,
        mergeKey,
        apply: (wb) => updateDashboardIn(wb, dashboardId, update),
        select: () => dashboardId,
    };
}
