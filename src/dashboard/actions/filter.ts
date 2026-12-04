// Filter actions: the selected marks become a "tuples" filter on each target sheet (stage
// dimension, origin.actionId), so only those exact combinations of values stay. Clearing
// the selection keeps the filter, removes it, or empties it (exclude all).
import {
    findField,
    isGeneratedField,
    nextId,
    sheetIds,
    type Action,
    type DimRef,
    type Filter,
    type FilterCondition,
    type Id,
    type Scalar,
    type Workbook,
} from '../../spec/index.ts';
import type { ActionEvent, HighlightMatch, MarkField } from './types.ts';
import { sameRef, sortedTuples } from './values.ts';

export type FilterAction = Extract<Action, { kind: 'filter' }>;

function dimRef(field: Id, date: DimRef['date']): DimRef {
    return date ? { field, date } : { field };
}

// The source columns that feed the action, and the target field each one filters:
// every dimension (All fields), or the mapped pairs (Selected fields)
export function mappedFields(
    action: FilterAction,
    fields: MarkField[],
): { index: number; target: DimRef }[] {
    const dims = fields.flatMap((field, index) =>
        field.role === 'dimension' && !isGeneratedField(field.field) ? [{ field, index }] : [],
    );
    if (action.fields.mode === 'all') {
        return dims.map(({ field, index }) => ({ index, target: dimRef(field.field, field.date) }));
    }
    return action.fields.pairs.flatMap((pair) =>
        dims
            .filter(({ field }) => field.field === pair.source)
            .map(({ field, index }) => ({ index, target: dimRef(pair.target, field.date) })),
    );
}

// The mapping narrowed to the fields the target sheet's data source has, once per field
function fieldsFor(
    workbook: Workbook,
    sheetId: Id,
    mapped: { index: number; target: DimRef }[],
): { index: number; target: DimRef }[] {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!dataSource) return [];
    const out: { index: number; target: DimRef }[] = [];
    for (const entry of mapped) {
        if (!findField(dataSource, entry.target.field)) continue;
        if (out.some((o) => sameRef(o.target, entry.target))) continue;
        out.push(entry);
    }
    return out;
}

export function actionFilterOf(workbook: Workbook, sheetId: Id, actionId: Id): Filter | undefined {
    return workbook.sheets
        .find((s) => s.id === sheetId)
        ?.filters.find((f) => f.origin?.actionId === actionId);
}

function setSheetFilters(
    workbook: Workbook,
    sheetId: Id,
    update: (filters: Filter[]) => Filter[],
): Workbook {
    return {
        ...workbook,
        sheets: workbook.sheets.map((s) =>
            s.id === sheetId ? { ...s, filters: update(s.filters) } : s,
        ),
    };
}

// Writes (or rewrites) the action's filter on one sheet. Same workbook when it is already so.
export function writeActionFilter(
    workbook: Workbook,
    sheetId: Id,
    actionId: Id,
    fields: DimRef[],
    values: Scalar[][],
): Workbook {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    if (!sheet || fields.length === 0) return workbook;
    const existing = sheet.filters.find((f) => f.origin?.actionId === actionId);
    const condition: FilterCondition = {
        kind: 'tuples',
        fields,
        values: sortedTuples(values),
        exclude: false,
    };
    const filter: Filter = {
        id: existing?.id ?? nextId('f', sheetIds(sheet)),
        field: fields[0].field,
        ...(fields[0].date ? { date: fields[0].date } : {}),
        stage: 'dimension',
        condition,
        origin: { actionId },
    };
    if (existing && JSON.stringify(existing) === JSON.stringify(filter)) return workbook;
    return setSheetFilters(workbook, sheetId, (filters) =>
        existing ? filters.map((f) => (f === existing ? filter : f)) : [...filters, filter],
    );
}

export function removeActionFilter(workbook: Workbook, sheetId: Id, actionId: Id): Workbook {
    if (!actionFilterOf(workbook, sheetId, actionId)) return workbook;
    return setSheetFilters(workbook, sheetId, (filters) =>
        filters.filter((f) => f.origin?.actionId !== actionId),
    );
}

// "Exclude all values": an action filter that keeps nothing. Its fields come from the
// filter that is there, else from the source view's columns.
export function excludeAll(
    workbook: Workbook,
    action: FilterAction,
    sheetId: Id,
    sourceFields: MarkField[],
): Workbook {
    const existing = actionFilterOf(workbook, sheetId, action.id);
    const fields =
        existing?.condition.kind === 'tuples'
            ? existing.condition.fields
            : fieldsFor(workbook, sheetId, mappedFields(action, sourceFields)).map((f) => f.target);
    return writeActionFilter(workbook, sheetId, action.id, fields, []);
}

export function runFilterAction(
    workbook: Workbook,
    action: FilterAction,
    event: ActionEvent,
): Workbook {
    // Run on single select only: several marks leave the targets as they are
    if (action.singleSelectOnly && event.marks.length > 1) return workbook;

    const mapped = mappedFields(action, event.fields);
    let next = workbook;
    for (const sheetId of action.targets) {
        if (event.marks.length === 0) {
            if (action.onClear === 'showAll') next = removeActionFilter(next, sheetId, action.id);
            else if (action.onClear === 'excludeAll')
                next = excludeAll(next, action, sheetId, event.fields);
            continue;
        }
        // A target without any of the fields can't be filtered by them: left alone
        const fields = fieldsFor(next, sheetId, mapped);
        if (fields.length === 0) continue;
        const values = event.marks.map((mark) => fields.map((f) => mark.values[f.index]));
        next = writeActionFilter(
            next,
            sheetId,
            action.id,
            fields.map((f) => f.target),
            values,
        );
    }
    return next;
}

// The selection a source sheet must have had for its filter actions to have written what
// the workbook holds now. Undo and redo bring back filters without the clicks that made
// them; this puts the matching marks back in the source's selection (match them with
// highlightKeys). Null when no filter action from this sheet has a filter with values.
export function sourceSelection(
    workbook: Workbook,
    dashboardId: Id,
    sheetId: Id,
): HighlightMatch | null {
    const dashboard = workbook.dashboards.find((d) => d.id === dashboardId);
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!dashboard || !dataSource) return null;

    for (const action of dashboard.actions) {
        if (action.kind !== 'filter' || !action.sources.includes(sheetId)) continue;
        if (action.runOn === 'hover') continue;
        for (const target of action.targets) {
            const filter = actionFilterOf(workbook, target, action.id);
            if (filter?.condition.kind !== 'tuples' || filter.condition.values.length === 0)
                continue;
            const { fields, values } = filter.condition;
            // Target fields back to the source fields they were mapped from
            const sources = fields.map((ref) => {
                const pair =
                    action.fields.mode === 'selected'
                        ? action.fields.pairs.find((p) => p.target === ref.field)
                        : undefined;
                const field = findField(dataSource, pair?.source ?? ref.field);
                return field ? { field: field.id, date: ref.date, dataType: field.dataType } : null;
            });
            if (sources.some((s) => s === null)) continue;
            return {
                fields: sources.map((s) => ({
                    field: s!.field,
                    ...(s!.date ? { date: s!.date } : {}),
                    dataType: s!.dataType,
                })),
                tuples: values,
            };
        }
    }
    return null;
}
