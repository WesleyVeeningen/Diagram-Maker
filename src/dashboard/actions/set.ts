// Change set values actions (Assign): the set's members become the values of its field on
// the clicked marks. Clearing keeps the members, adds every value, or removes them all.
import {
    findField,
    type Action,
    type DataSource,
    type SetDefinition,
    type SetField,
    type Workbook,
} from '../../spec/index.ts';
import type { ActionEvent } from './types.ts';
import { distinctTuples, sortedTuples } from './values.ts';

export type SetAction = Extract<Action, { kind: 'set' }>;

// "Every value" as a definition that stays right when the data changes: each member has a
// count of zero or more. Works for null too, and needs no query to list the members.
export function allMembers(set: SetField): SetDefinition {
    return {
        kind: 'condition',
        condition: { kind: 'compare', by: set.of, aggregation: 'count', op: '>=', value: 0 },
    };
}

// The data source that holds the set: the source sheet's
function setLocation(
    workbook: Workbook,
    action: SetAction,
    sheetId: string,
): { dataSource: DataSource; set: SetField } | undefined {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    const field = dataSource && findField(dataSource, action.setField);
    if (!dataSource || field?.source !== 'set') return undefined;
    return { dataSource, set: field };
}

// The definition the event asks for, or undefined to leave the set as it is
export function setDefinitionFor(
    action: SetAction,
    set: SetField,
    event: ActionEvent,
): SetDefinition | undefined {
    if (event.marks.length === 0) {
        if (action.onClear === 'removeAll') return { kind: 'fixed', members: [] };
        if (action.onClear === 'addAll') return allMembers(set);
        return undefined;
    }
    // The set's own field, uncut
    const column = event.fields.findIndex(
        (f) => f.field === set.of && f.role === 'dimension' && (!f.date || f.date.mode === 'exact'),
    );
    if (column === -1) return undefined;
    const members = sortedTuples(
        distinctTuples(event.marks.map((mark) => [mark.values[column]])),
    ).map(([value]) => value);
    return { kind: 'fixed', members };
}

export function runSetAction(workbook: Workbook, action: SetAction, event: ActionEvent): Workbook {
    const located = setLocation(workbook, action, event.sheetId);
    if (!located) return workbook;
    const { dataSource, set } = located;
    const definition = setDefinitionFor(action, set, event);
    if (!definition || JSON.stringify(definition) === JSON.stringify(set.definition))
        return workbook;
    const updated: SetField = { ...set, definition };
    return {
        ...workbook,
        dataSources: workbook.dataSources.map((d) =>
            d === dataSource ? { ...d, fields: d.fields.map((f) => (f === set ? updated : f)) } : d,
        ),
    };
}
