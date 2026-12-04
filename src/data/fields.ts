// What the user can do to a field in the data pane: rename, hide, change type, change role.
// Pure functions on a DataSource that return a new one (or the same object when nothing
// changed). After a type change, call refreshView() so the SQL view casts the column.
import {
    canBeContinuous,
    SpecError,
    type DataSource,
    type DataType,
    type Field,
    type Id,
    type Role,
} from '../spec/index.ts';
import { defaultDimensionAggregation } from './infer.ts';

function getField(dataSource: DataSource, fieldId: Id): Field {
    const field = dataSource.fields.find((f) => f.id === fieldId);
    if (!field) throw new SpecError(`Field "${fieldId}" does not exist`);
    return field;
}

function changeField(dataSource: DataSource, fieldId: Id, update: (field: Field) => Field) {
    const field = getField(dataSource, fieldId);
    const next = update(field);
    if (JSON.stringify(next) === JSON.stringify(field)) return dataSource;
    return { ...dataSource, fields: dataSource.fields.map((f) => (f.id === fieldId ? next : f)) };
}

function isNumber(dataType: DataType): boolean {
    return dataType === 'integer' || dataType === 'float';
}

// Names are what formulas refer to ([Sales]), so they must be unique per data source
export function renameField(dataSource: DataSource, fieldId: Id, name: string): DataSource {
    const trimmed = name.trim();
    if (!trimmed) throw new SpecError('A field name cannot be empty');
    const clash = dataSource.fields.find((f) => f.name === trimmed && f.id !== fieldId);
    if (clash) throw new SpecError(`A field called "${trimmed}" already exists`);
    return changeField(dataSource, fieldId, (field) => ({ ...field, name: trimmed }));
}

// Hidden fields leave the data pane but keep working in calcs and views that use them
export function setFieldHidden(dataSource: DataSource, fieldId: Id, hidden: boolean): DataSource {
    return changeField(dataSource, fieldId, (field) => {
        const next: Field = { ...field, hidden: true };
        if (!hidden) delete next.hidden;
        return next;
    });
}

// "Change Data Type". Only for columns: a calc's type comes from its formula.
// Values that don't convert become null (the view uses TRY_CAST).
export function setFieldDataType(
    dataSource: DataSource,
    fieldId: Id,
    dataType: DataType,
): DataSource {
    const field = getField(dataSource, fieldId);
    if (field.source !== 'column') {
        throw new SpecError(`Only the type of a column can be changed, not of a ${field.source}`);
    }
    // Casting rules (data-and-fields.md §4.1): a boolean never becomes a date
    if (field.dataType === 'boolean' && (dataType === 'date' || dataType === 'datetime')) {
        throw new SpecError('A boolean cannot be changed into a date');
    }

    return changeField(dataSource, fieldId, (f) => {
        const next: Field = { ...f, dataType };

        // Text and booleans can't be added up, so a measure turned into text becomes a
        // dimension, like in Tableau
        if (next.role === 'measure' && !canBeContinuous(dataType)) {
            next.role = 'dimension';
        }
        if (next.role === 'dimension') {
            next.defaultAggregation = defaultDimensionAggregation(dataType);
            if (!canBeContinuous(dataType)) next.kind = 'discrete';
        } else if (!isNumber(dataType)) {
            // A date measure: SUM and AVG mean nothing for dates
            next.defaultAggregation = 'max';
        }

        // Latitude and longitude only make sense on numbers
        const latLong = next.geoRole === 'latitude' || next.geoRole === 'longitude';
        if (latLong && !isNumber(dataType)) delete next.geoRole;
        return next;
    });
}

// "Convert to Dimension / Measure". The kind follows the role. Text or a boolean turned
// into a measure is counted (like setFieldRole in src/spec), and a number dimension
// turned into a measure is summed again.
export function setFieldRole(dataSource: DataSource, fieldId: Id, role: Role): DataSource {
    return changeField(dataSource, fieldId, (field) => {
        if (role === 'dimension') return { ...field, role, kind: 'discrete' };
        let defaultAggregation = field.defaultAggregation;
        if (isNumber(field.dataType) && defaultAggregation === 'countd') defaultAggregation = 'sum';
        if (!canBeContinuous(field.dataType, defaultAggregation)) defaultAggregation = 'count';
        return { ...field, role, kind: 'continuous', defaultAggregation };
    });
}
