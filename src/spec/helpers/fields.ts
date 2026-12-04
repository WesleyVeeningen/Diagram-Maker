// Fields of a data source: calculated fields, groups, bins, sets, renames, defaults and
// hierarchies. Changes here show up on every sheet that uses the data source.
import type { Aggregation, DataType, Id, Kind, Role } from '../common.ts';
import type { CalcField, DataSource, Field } from '../dataSource.ts';
import { nextId } from '../ids.ts';
import { canBeContinuous } from '../resolve.ts';
import type { Workbook } from '../workbook.ts';
import {
    getDataSource,
    getField,
    replaceById,
    SpecError,
    updateDataSource,
    type WithOptionalId,
} from './internal.ts';

// Field names are what calc formulas refer to ([Profit Ratio]), so they must be unique
function checkNameFree(dataSource: DataSource, name: string, exceptId?: Id) {
    if (!name.trim()) throw new SpecError('A field name cannot be empty');
    const clash = dataSource.fields.find((field) => field.name === name && field.id !== exceptId);
    if (clash) throw new SpecError(`A field called "${name}" already exists`);
}

function freeFieldId(dataSource: DataSource, prefix: string, id?: Id): Id {
    const taken = dataSource.fields.map((field) => field.id);
    const fieldId = id ?? nextId(prefix, taken);
    if (taken.includes(fieldId)) throw new SpecError(`Field "${fieldId}" already exists`);
    if (fieldId.startsWith('$')) throw new SpecError('Field ids starting with "$" are reserved');
    return fieldId;
}

// Add any field (group, bin, set, column, calc). The id is made up when it isn't given.
export function addField(
    workbook: Workbook,
    dataSourceId: Id,
    field: WithOptionalId<Field>,
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    checkNameFree(dataSource, field.name);
    if ('of' in field) getField(dataSource, field.of);
    const id = freeFieldId(dataSource, field.source, field.id);
    const added = { ...field, id } as Field;
    return updateDataSource(workbook, dataSourceId, (d) => ({
        ...d,
        fields: [...d.fields, added],
    }));
}

export interface NewCalculatedField {
    id?: Id;
    name: string;
    formula: string;
    // What src/calc's checker found for the formula
    dataType: DataType;
    role: Role;
    // Default: measures continuous, dimensions discrete
    kind?: Kind;
    // Default: 'agg' for a measure (the formula aggregates itself), 'count' for a dimension
    defaultAggregation?: Aggregation;
}

export function addCalculatedField(
    workbook: Workbook,
    dataSourceId: Id,
    calc: NewCalculatedField,
): Workbook {
    const field: WithOptionalId<CalcField> = {
        id: calc.id,
        name: calc.name,
        source: 'calc',
        formula: calc.formula,
        dataType: calc.dataType,
        role: calc.role,
        kind: calc.kind ?? (calc.role === 'measure' ? 'continuous' : 'discrete'),
        defaultAggregation: calc.defaultAggregation ?? (calc.role === 'measure' ? 'agg' : 'count'),
    };
    if (field.id === undefined) delete field.id;
    return addField(workbook, dataSourceId, field);
}

// Edit a calculated field's formula or what the checker found for it
export function updateCalculatedField(
    workbook: Workbook,
    dataSourceId: Id,
    fieldId: Id,
    changes: Partial<Omit<NewCalculatedField, 'id'>>,
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    const field = getField(dataSource, fieldId);
    if (field.source !== 'calc') throw new SpecError(`Field "${fieldId}" is not a calculation`);
    if (changes.name !== undefined) checkNameFree(dataSource, changes.name, fieldId);
    return changeField(workbook, dataSourceId, fieldId, (f) => ({ ...f, ...changes }) as Field);
}

function changeField(
    workbook: Workbook,
    dataSourceId: Id,
    fieldId: Id,
    update: (field: Field) => Field,
): Workbook {
    return updateDataSource(workbook, dataSourceId, (dataSource) => {
        const fields = replaceById(dataSource.fields, fieldId, (field) => {
            const next = update(field);
            return JSON.stringify(next) === JSON.stringify(field) ? field : next;
        });
        return fields === dataSource.fields ? dataSource : { ...dataSource, fields };
    });
}

// Renaming never touches sheets: they point at field ids, not names
export function renameField(
    workbook: Workbook,
    dataSourceId: Id,
    fieldId: Id,
    name: string,
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    getField(dataSource, fieldId);
    checkNameFree(dataSource, name, fieldId);
    return changeField(workbook, dataSourceId, fieldId, (field) => ({ ...field, name }));
}

// "Default Properties > Aggregation". Pills already in views keep their own aggregation.
export function setDefaultAggregation(
    workbook: Workbook,
    dataSourceId: Id,
    fieldId: Id,
    aggregation: Aggregation,
): Workbook {
    const field = getField(getDataSource(workbook, dataSourceId), fieldId);
    if (field.defaultAggregation === 'agg' && aggregation !== 'agg') {
        throw new SpecError('A calculation that aggregates itself keeps the AGG aggregation');
    }
    return changeField(workbook, dataSourceId, fieldId, (f) => ({
        ...f,
        defaultAggregation: aggregation,
    }));
}

// "Convert to Dimension/Measure" in the data pane. The kind follows the new role. A text or
// boolean field turned into a measure is counted, so it can be continuous.
export function setFieldRole(
    workbook: Workbook,
    dataSourceId: Id,
    fieldId: Id,
    role: Role,
): Workbook {
    getField(getDataSource(workbook, dataSourceId), fieldId);
    return changeField(workbook, dataSourceId, fieldId, (field) => {
        if (role === 'dimension') return { ...field, role, kind: 'discrete' };
        const defaultAggregation = canBeContinuous(field.dataType, field.defaultAggregation)
            ? field.defaultAggregation
            : 'count';
        return { ...field, role, kind: 'continuous', defaultAggregation };
    });
}

export function addHierarchy(
    workbook: Workbook,
    dataSourceId: Id,
    hierarchy: { id?: Id; name: string; levels: Id[] },
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    if (hierarchy.levels.length < 2) throw new SpecError('A hierarchy needs at least two levels');
    for (const level of hierarchy.levels) {
        getField(dataSource, level);
        if (dataSource.hierarchies.some((h) => h.levels.includes(level))) {
            throw new SpecError(`Field "${level}" is already in a hierarchy`);
        }
    }
    const taken = dataSource.hierarchies.map((h) => h.id);
    const id = hierarchy.id ?? nextId('h', taken);
    if (taken.includes(id)) throw new SpecError(`Hierarchy "${id}" already exists`);

    const added = { id, name: hierarchy.name, levels: hierarchy.levels };
    return updateDataSource(workbook, dataSourceId, (d) => ({
        ...d,
        hierarchies: [...d.hierarchies, added],
    }));
}
