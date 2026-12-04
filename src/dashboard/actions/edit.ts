// Creating, changing and removing actions on a dashboard. Pure; the actions dialog and
// the "Use as filter" button in src/ui/dashboard wrap these in undoable commands.
import {
    addAction,
    dashboardIds,
    findField,
    isGeneratedField,
    nextId,
    removeAction,
    removeActionFilters,
    sheetPills,
    type Action,
    type Dashboard,
    type Id,
    type LayoutNode,
    type Workbook,
} from '../../spec/index.ts';
import { excludeAll } from './filter.ts';
import type { MarkField } from './types.ts';

export type ActionKind = Action['kind'];

export const ACTION_KINDS: { kind: ActionKind; label: string }[] = [
    { kind: 'filter', label: 'Filter' },
    { kind: 'highlight', label: 'Highlight' },
    { kind: 'parameter', label: 'Change parameter' },
    { kind: 'set', label: 'Change set values' },
    { kind: 'goToSheet', label: 'Go to sheet' },
    { kind: 'url', label: 'Go to URL' },
];

function layoutSheets(node: LayoutNode): Id[] {
    if (node.type === 'item') return node.item.kind === 'sheet' ? [node.item.sheetId] : [];
    return node.children.flatMap(layoutSheets);
}

// The sheets on a dashboard, tiled then floating, each once
export function dashboardSheets(dashboard: Dashboard): Id[] {
    return [
        ...new Set([
            ...layoutSheets(dashboard.root),
            ...dashboard.floating.flatMap((f) => layoutSheets(f.node)),
        ]),
    ];
}

// A name no other action on the dashboard has: "Filter 1", "Filter 2", ...
export function freeActionName(dashboard: Dashboard, base: string): string {
    const taken = new Set(dashboard.actions.map((a) => a.name));
    for (let n = 1; ; n++) {
        const name = `${base} ${n}`;
        if (!taken.has(name)) return name;
    }
}

// A new action of this kind with sensible defaults: from the first sheet on the dashboard
// to every other one. Undefined when the dashboard has nothing it could use.
export function newAction(workbook: Workbook, dashboard: Dashboard, kind: ActionKind): Action {
    const sheets = dashboardSheets(dashboard);
    const source = sheets[0] ?? workbook.sheets[0]?.id ?? '';
    const others = sheets.filter((id) => id !== source);
    const targets = others.length > 0 ? others : [source];
    const label = ACTION_KINDS.find((k) => k.kind === kind)!.label;
    const base = {
        id: nextId('action', dashboardIds(dashboard)),
        name: freeActionName(dashboard, label),
        sources: [source],
    };
    const sheet = workbook.sheets.find((s) => s.id === source);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    const firstDimension = dataSource?.fields.find((f) => f.role === 'dimension' && !f.hidden);

    switch (kind) {
        case 'filter':
            return {
                ...base,
                kind,
                runOn: 'select',
                targets,
                singleSelectOnly: false,
                fields: { mode: 'all' },
                onClear: 'showAll',
            };
        case 'highlight':
            return { ...base, kind, runOn: 'hover', targets, fields: { mode: 'all' } };
        case 'parameter':
            return {
                ...base,
                kind,
                runOn: 'select',
                parameterId: workbook.parameters[0]?.id ?? '',
                field: firstDimension?.id ?? '',
                onClear: { mode: 'keep' },
            };
        case 'set':
            return {
                ...base,
                kind,
                runOn: 'select',
                setField: dataSource?.fields.find((f) => f.source === 'set')?.id ?? '',
                mode: 'assign',
                onClear: 'keep',
            };
        case 'goToSheet':
            return {
                ...base,
                kind,
                runOn: 'select',
                target: workbook.order.find((id) => id !== dashboard.id) ?? dashboard.id,
            };
        case 'url':
            return {
                ...base,
                kind,
                runOn: 'menu',
                template: 'https://',
                target: { mode: 'newTab' },
                encodeValues: true,
            };
    }
}

// What is wrong with an action before it can be saved, in a short sentence
export function actionProblem(workbook: Workbook, action: Action): string | undefined {
    if (!action.name.trim()) return 'Give the action a name';
    if (action.sources.length === 0) return 'Pick at least one source sheet';
    switch (action.kind) {
        case 'filter':
            if (action.targets.length === 0) return 'Pick at least one target sheet';
            if (action.fields.mode === 'selected' && action.fields.pairs.length === 0)
                return 'Map at least one field';
            break;
        case 'highlight':
            if (action.targets.length === 0) return 'Pick at least one target sheet';
            if (action.fields.mode === 'selected' && action.fields.fields.length === 0)
                return 'Pick at least one field';
            break;
        case 'parameter':
            if (!workbook.parameters.some((p) => p.id === action.parameterId))
                return 'Pick a parameter';
            if (!action.field) return 'Pick a field';
            break;
        case 'set':
            if (!action.setField) return 'Pick a set';
            break;
        case 'url':
            if (!/^(https?:|mailto:)/i.test(action.template.trim()))
                return 'The URL starts with http://, https:// or mailto:';
            break;
    }
    return undefined;
}

// The dimensions on a sheet's shelves and Marks card, the way its view's columns name
// them. Lets "exclude all" write its filter before anyone has selected anything.
export function sheetDimensions(workbook: Workbook, sheetId: Id): MarkField[] {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!sheet || !dataSource) return [];
    const out: MarkField[] = [];
    for (const { pill } of sheetPills(sheet)) {
        if (isGeneratedField(pill.field)) continue;
        const field = findField(dataSource, pill.field);
        const role = pill.role ?? field?.role;
        if (!field || role !== 'dimension') continue;
        const ref: MarkField = {
            field: field.id,
            ...(pill.date ? { date: pill.date } : {}),
            role: 'dimension',
            dataType: field.dataType,
        };
        if (
            !out.some(
                (o) => o.field === ref.field && JSON.stringify(o.date) === JSON.stringify(ref.date),
            )
        )
            out.push(ref);
    }
    return out;
}

// A filter action set to "exclude all" starts out excluding, like a master-detail view
// that stays empty until something is picked
function startExcluding(workbook: Workbook, action: Action): Workbook {
    if (action.kind !== 'filter' || action.onClear !== 'excludeAll') return workbook;
    const fields = sheetDimensions(workbook, action.sources[0]);
    return action.targets.reduce(
        (wb, sheetId) => excludeAll(wb, action, sheetId, fields),
        workbook,
    );
}

// Adds the action, or replaces the one with its id. A changed action starts over: the
// filters it wrote are dropped, since they may point at old targets or fields.
export function saveAction(workbook: Workbook, dashboardId: Id, action: Action): Workbook {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    if (!dashboard) throw new Error(`Unknown dashboard "${dashboardId}"`);
    const old = dashboard.actions.find((a) => a.id === action.id);
    if (old && JSON.stringify(old) === JSON.stringify(action)) return workbook;

    let next: Workbook;
    if (old) {
        next = removeActionFilters(workbook, action.id);
        next = {
            ...next,
            dashboards: next.dashboards.map((d) =>
                d.id === dashboardId
                    ? { ...d, actions: d.actions.map((a) => (a.id === action.id ? action : a)) }
                    : d,
            ),
        };
    } else {
        next = addAction(workbook, dashboardId, action);
    }
    return startExcluding(next, action);
}

export function deleteAction(workbook: Workbook, dashboardId: Id, actionId: Id): Workbook {
    return removeAction(workbook, dashboardId, actionId);
}

// ---------------------------------------------------------------------------------------
// "Use as filter": one click makes a sheet filter every other sheet on the dashboard
// ---------------------------------------------------------------------------------------

export function filterFromSheetAction(dashboard: Dashboard, sheetId: Id): Action | undefined {
    return dashboard.actions.find(
        (a) =>
            a.kind === 'filter' &&
            a.runOn === 'select' &&
            a.sources.length === 1 &&
            a.sources[0] === sheetId &&
            a.fields.mode === 'all',
    );
}

export function toggleUseAsFilter(
    workbook: Workbook,
    dashboardId: Id,
    sheetId: Id,
    sheetName: string,
): Workbook {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    if (!dashboard) throw new Error(`Unknown dashboard "${dashboardId}"`);
    const existing = filterFromSheetAction(dashboard, sheetId);
    if (existing) return deleteAction(workbook, dashboardId, existing.id);
    const targets = dashboardSheets(dashboard).filter((id) => id !== sheetId);
    if (targets.length === 0) return workbook;
    return saveAction(workbook, dashboardId, {
        id: nextId('action', dashboardIds(dashboard)),
        name: `Filter from ${sheetName}`,
        kind: 'filter',
        sources: [sheetId],
        runOn: 'select',
        targets,
        singleSelectOnly: false,
        fields: { mode: 'all' },
        onClear: 'showAll',
    });
}
