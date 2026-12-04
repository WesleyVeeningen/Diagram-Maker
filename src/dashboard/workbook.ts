// Workbook-level dashboard edits the spec helpers don't have yet: change one dashboard,
// rename it, remove it. Pure; the same workbook comes back when nothing changed.
import type { Dashboard, Id, Workbook } from '../spec/index.ts';

export function updateDashboardIn(
    workbook: Workbook,
    dashboardId: Id,
    update: (dashboard: Dashboard) => Dashboard,
): Workbook {
    const index = workbook.dashboards.findIndex((d) => d.id === dashboardId);
    if (index === -1) throw new Error(`Unknown dashboard "${dashboardId}"`);
    const updated = update(workbook.dashboards[index]);
    if (updated === workbook.dashboards[index]) return workbook;
    return {
        ...workbook,
        dashboards: workbook.dashboards.map((d, i) => (i === index ? updated : d)),
    };
}

export function renameDashboard(workbook: Workbook, dashboardId: Id, name: string): Workbook {
    if (!name.trim()) throw new Error('A dashboard name cannot be empty');
    return updateDashboardIn(workbook, dashboardId, (d) => (d.name === name ? d : { ...d, name }));
}

// Removes the dashboard and the filters its actions wrote on sheets
export function removeDashboard(workbook: Workbook, dashboardId: Id): Workbook {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    if (!dashboard) throw new Error(`Unknown dashboard "${dashboardId}"`);
    const actionIds = new Set(dashboard.actions.map((action) => action.id));
    const sheets = workbook.sheets.map((sheet) => {
        const filters = sheet.filters.filter(
            (filter) => !filter.origin || !actionIds.has(filter.origin.actionId),
        );
        return filters.length === sheet.filters.length ? sheet : { ...sheet, filters };
    });
    return {
        ...workbook,
        sheets,
        dashboards: workbook.dashboards.filter((d) => d.id !== dashboardId),
        order: workbook.order.filter((id) => id !== dashboardId),
    };
}
