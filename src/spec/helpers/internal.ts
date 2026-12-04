// Shared plumbing for the helpers: lookups that throw, and immutable updates that keep
// unchanged branches (and return the same object when nothing changed).
import type { Id } from '../common.ts';
import type { DataSource, Field } from '../dataSource.ts';
import type { Dashboard } from '../dashboard.ts';
import { findDataSource, findField, findPill, type LocatedPill } from '../resolve.ts';
import type { Sheet } from '../sheet.ts';
import type { Workbook } from '../workbook.ts';

// Thrown when a helper is called with an id that doesn't exist or an action that doesn't
// apply. These are programming errors: the UI should have prevented them.
export class SpecError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SpecError';
    }
}

// Replace one item of an array by id. Returns the same array if `update` changed nothing.
export function replaceById<T extends { id: Id }>(list: T[], id: Id, update: (item: T) => T): T[] {
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) return list;
    const updated = update(list[index]);
    if (updated === list[index]) return list;
    return list.map((item, i) => (i === index ? updated : item));
}

export function getSheet(workbook: Workbook, sheetId: Id): Sheet {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    if (!sheet) throw new SpecError(`Unknown sheet "${sheetId}"`);
    return sheet;
}

export function getDataSource(workbook: Workbook, dataSourceId: Id): DataSource {
    const dataSource = findDataSource(workbook, dataSourceId);
    if (!dataSource) throw new SpecError(`Unknown data source "${dataSourceId}"`);
    return dataSource;
}

export function getSheetDataSource(workbook: Workbook, sheet: Sheet): DataSource {
    return getDataSource(workbook, sheet.dataSourceId);
}

export function getField(dataSource: DataSource, fieldId: Id): Field {
    const field = findField(dataSource, fieldId);
    if (!field) throw new SpecError(`Unknown field "${fieldId}" in data source "${dataSource.id}"`);
    return field;
}

export function getPill(sheet: Sheet, pillId: Id): LocatedPill {
    const located = findPill(sheet, pillId);
    if (!located) throw new SpecError(`Unknown pill "${pillId}" on sheet "${sheet.id}"`);
    return located;
}

export function getDashboard(workbook: Workbook, dashboardId: Id): Dashboard {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    if (!dashboard) throw new SpecError(`Unknown dashboard "${dashboardId}"`);
    return dashboard;
}

export function updateSheet(
    workbook: Workbook,
    sheetId: Id,
    update: (sheet: Sheet) => Sheet,
): Workbook {
    getSheet(workbook, sheetId);
    const sheets = replaceById(workbook.sheets, sheetId, update);
    return sheets === workbook.sheets ? workbook : { ...workbook, sheets };
}

export function updateDataSource(
    workbook: Workbook,
    dataSourceId: Id,
    update: (dataSource: DataSource) => DataSource,
): Workbook {
    getDataSource(workbook, dataSourceId);
    const dataSources = replaceById(workbook.dataSources, dataSourceId, update);
    return dataSources === workbook.dataSources ? workbook : { ...workbook, dataSources };
}

export function updateDashboard(
    workbook: Workbook,
    dashboardId: Id,
    update: (dashboard: Dashboard) => Dashboard,
): Workbook {
    getDashboard(workbook, dashboardId);
    const dashboards = replaceById(workbook.dashboards, dashboardId, update);
    return dashboards === workbook.dashboards ? workbook : { ...workbook, dashboards };
}

// Drop the keys whose value is undefined, so optional fields that were cleared don't show
// up as `"key": undefined` (deep-equal and JSON round trips stay clean)
export function withoutUndefined<T extends object>(value: T): T {
    const copy = { ...value };
    for (const key of Object.keys(copy) as (keyof T)[]) {
        if (copy[key] === undefined) delete copy[key];
    }
    return copy;
}

// Copy without the given keys
export function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
    const copy = { ...value };
    for (const key of keys) delete copy[key];
    return copy;
}

// "This object type, but the id may be left out". Works on unions member by member.
export type WithOptionalId<T> = T extends unknown ? Omit<T, 'id'> & { id?: Id } : never;
