// Workbook-level helpers: create a workbook, add data sources, sheets and parameters.
import type { Id, Scalar } from '../common.ts';
import type { Action } from '../dashboard.ts';
import type { DataSource } from '../dataSource.ts';
import { nextId } from '../ids.ts';
import type { Sheet } from '../sheet.ts';
import { CURRENT_VERSION, type Parameter, type Workbook } from '../workbook.ts';
import { removeActionFilters, removeDashboardItems } from './dashboards.ts';
import {
    getDataSource,
    getSheet,
    replaceById,
    SpecError,
    updateSheet,
    type WithOptionalId,
} from './internal.ts';

export function createWorkbook(): Workbook {
    return {
        version: CURRENT_VERSION,
        dataSources: [],
        parameters: [],
        sheets: [],
        dashboards: [],
        order: [],
    };
}

// The data source comes from src/data (#12), which infers its fields
export function addDataSource(workbook: Workbook, dataSource: DataSource): Workbook {
    if (workbook.dataSources.some((d) => d.id === dataSource.id)) {
        throw new SpecError(`Data source "${dataSource.id}" already exists`);
    }
    return { ...workbook, dataSources: [...workbook.dataSources, dataSource] };
}

// A blank sheet: empty shelves, one Automatic Marks card, default options
export function emptySheet(id: Id, name: string, dataSourceId: Id): Sheet {
    return {
        id,
        name,
        dataSourceId,
        columns: [],
        rows: [],
        pages: [],
        filters: [],
        measureValues: [],
        layers: [{ id: 'l1', markType: 'auto', encodings: { label: [], detail: [], tooltip: [] } }],
        options: {
            showEmptyRows: false,
            showEmptyColumns: false,
            stack: 'auto',
            aggregateMeasures: true,
        },
        totals: {
            rowGrandTotals: false,
            columnGrandTotals: false,
            rowGrandTotalsAt: 'right',
            columnGrandTotalsAt: 'bottom',
            using: 'automatic',
        },
        analytics: [],
    };
}

export interface NewSheet {
    dataSourceId: Id;
    id?: Id;
    name?: string;
}

// Adds a blank sheet at the end of the tab order
export function addSheet(workbook: Workbook, options: NewSheet): Workbook {
    getDataSource(workbook, options.dataSourceId);
    const taken = [...workbook.sheets, ...workbook.dashboards, ...(workbook.stories ?? [])].map(
        (item) => item.id,
    );
    const id = options.id ?? nextId('sheet', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used`);

    const name = options.name ?? `Sheet ${workbook.sheets.length + 1}`;
    const sheet = emptySheet(id, name, options.dataSourceId);
    return { ...workbook, sheets: [...workbook.sheets, sheet], order: [...workbook.order, id] };
}

export function renameSheet(workbook: Workbook, sheetId: Id, name: string): Workbook {
    if (!name.trim()) throw new SpecError('A sheet name cannot be empty');
    return updateSheet(workbook, sheetId, (sheet) =>
        sheet.name === name ? sheet : { ...sheet, name },
    );
}

// Removes the sheet and everything that points at it: its dashboard tiles, legends and
// filter cards, actions left without sources or targets, and the filters those actions
// wrote on other sheets
export function removeSheet(workbook: Workbook, sheetId: Id): Workbook {
    getSheet(workbook, sheetId);
    const withoutSheet: Workbook = {
        ...workbook,
        sheets: workbook.sheets.filter((sheet) => sheet.id !== sheetId),
        order: workbook.order.filter((id) => id !== sheetId),
    };

    const withoutTiles = removeDashboardItems(withoutSheet, (item) => {
        if (item.kind === 'sheet' || item.kind === 'legend' || item.kind === 'filterCard') {
            return item.sheetId === sheetId;
        }
        if (item.kind === 'navigation') return item.target === sheetId;
        return false;
    });

    const mentionsSheet = (action: Action) =>
        action.sources.includes(sheetId) ||
        ((action.kind === 'filter' || action.kind === 'highlight') &&
            action.targets.includes(sheetId)) ||
        (action.kind === 'goToSheet' && action.target === sheetId);

    const dashboards = withoutTiles.dashboards.map((dashboard) => {
        if (!dashboard.actions.some(mentionsSheet)) return dashboard;
        const actions = dashboard.actions.flatMap((action): Action[] => {
            if (!mentionsSheet(action)) return [action];
            const sources = action.sources.filter((id) => id !== sheetId);
            if (sources.length === 0) return [];
            if (action.kind === 'filter' || action.kind === 'highlight') {
                const targets = action.targets.filter((id) => id !== sheetId);
                if (targets.length === 0) return [];
                return [{ ...action, sources, targets }];
            }
            if (action.kind === 'goToSheet' && action.target === sheetId) return [];
            return [{ ...action, sources }];
        });
        return { ...dashboard, actions };
    });

    // Filters written by actions that are gone go too
    const keptActions = new Set(dashboards.flatMap((d) => d.actions.map((a) => a.id)));
    const droppedActions = workbook.dashboards
        .flatMap((d) => d.actions.map((a) => a.id))
        .filter((id) => !keptActions.has(id));
    return removeActionFilters({ ...withoutTiles, dashboards }, ...droppedActions);
}

export type NewParameter = WithOptionalId<Parameter>;

export function addParameter(workbook: Workbook, parameter: NewParameter): Workbook {
    const taken = workbook.parameters.map((p) => p.id);
    const id = parameter.id ?? nextId('param', taken);
    if (taken.includes(id)) throw new SpecError(`Parameter "${id}" already exists`);
    return { ...workbook, parameters: [...workbook.parameters, { ...parameter, id }] };
}

// Sets the current value. Checking it against the allowed values is validate()'s job.
export function setParameterValue(workbook: Workbook, parameterId: Id, value: Scalar): Workbook {
    if (!workbook.parameters.some((p) => p.id === parameterId)) {
        throw new SpecError(`Unknown parameter "${parameterId}"`);
    }
    const parameters = replaceById(workbook.parameters, parameterId, (parameter) =>
        parameter.value === value ? parameter : { ...parameter, value },
    );
    return parameters === workbook.parameters ? workbook : { ...workbook, parameters };
}
