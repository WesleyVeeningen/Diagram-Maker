// Commands for the data pane: new and edited bins, groups and sets, parameters and their
// values, hierarchies, and drilling. Each wraps a spec helper or a src/calc/params function,
// so undo, redo and the status bar work like every other change.
import { drill, drillControl, dropOnField, removeFromHierarchy } from '../../calc/params/index.ts';
import {
    addField,
    addParameter,
    findField,
    nextId,
    setParameterValue,
    SpecError,
    type Field,
    type Id,
    type NewParameter,
    type Parameter,
    type Scalar,
    type WithOptionalId,
    type Workbook,
} from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';

// A new bin, group or set, made by the src/calc/params builders
export function addFieldCommand(dataSourceId: Id, field: WithOptionalId<Field>): Command {
    return {
        label: `Create ${field.name}`,
        apply: (wb) => addField(wb, dataSourceId, field),
    };
}

// The id addField() will give a field, so a dialog can refer to the field it is creating
export function nextFieldId(workbook: Workbook, dataSourceId: Id, source: string): Id {
    const dataSource = workbook.dataSources.find((d) => d.id === dataSourceId);
    return nextId(source, dataSource?.fields.map((field) => field.id) ?? []);
}

// Edit a bin, group or set in place. Its id stays, so the pills on sheets follow along.
export function replaceFieldCommand(dataSourceId: Id, field: Field): Command {
    return {
        label: `Edit ${field.name}`,
        apply(wb) {
            const dataSource = wb.dataSources.find((d) => d.id === dataSourceId);
            const old = dataSource && findField(dataSource, field.id);
            if (!dataSource || !old) throw new SpecError(`Unknown field "${field.id}"`);
            if (JSON.stringify(old) === JSON.stringify(field)) return wb;
            const clash = dataSource.fields.some((f) => f.name === field.name && f.id !== field.id);
            if (clash) throw new SpecError(`A field called "${field.name}" already exists`);
            const fields = dataSource.fields.map((f) => (f.id === field.id ? field : f));
            return {
                ...wb,
                dataSources: wb.dataSources.map((d) =>
                    d.id === dataSourceId ? { ...dataSource, fields } : d,
                ),
            };
        },
    };
}

export function addParameterCommand(parameter: NewParameter): Command {
    return { label: `Create ${parameter.name}`, apply: (wb) => addParameter(wb, parameter) };
}

export function replaceParameterCommand(parameter: Parameter): Command {
    return {
        label: `Edit ${parameter.name}`,
        apply(wb) {
            const old = wb.parameters.find((p) => p.id === parameter.id);
            if (!old) throw new SpecError(`Unknown parameter "${parameter.id}"`);
            if (JSON.stringify(old) === JSON.stringify(parameter)) return wb;
            return {
                ...wb,
                parameters: wb.parameters.map((p) => (p.id === parameter.id ? parameter : p)),
            };
        },
    };
}

// A control's new value. A slider drag is one undo step: same key within 500 ms merges.
export function parameterValueCommand(parameter: Parameter, value: Scalar): Command {
    return {
        label: `Set ${parameter.name}`,
        mergeKey: `parameter:${parameter.id}`,
        apply: (wb) => setParameterValue(wb, parameter.id, value),
    };
}

// Drop a field onto another one in the data pane: a new hierarchy, or one level more
export function hierarchyDropCommand(dataSourceId: Id, dragged: Field, target: Field): Command {
    return {
        label: `Add ${dragged.name} below ${target.name}`,
        apply: (wb) => dropOnField(wb, dataSourceId, dragged.id, target.id),
    };
}

export function removeFromHierarchyCommand(dataSourceId: Id, field: Field): Command {
    return {
        label: `Remove ${field.name} from its hierarchy`,
        apply: (wb) => removeFromHierarchy(wb, dataSourceId, field.id),
    };
}

// The + / − on a pill or header
export function drillCommand(workbook: Workbook, sheetId: Id, pillId: Id, title: string) {
    const control = drillControl(workbook, sheetId, pillId);
    if (!control) return undefined;
    const command: Command = {
        label: `${control === 'down' ? 'Drill down' : 'Drill up'} on ${title}`,
        apply: (wb) => drill(wb, sheetId, pillId),
    };
    return { control, command };
}
