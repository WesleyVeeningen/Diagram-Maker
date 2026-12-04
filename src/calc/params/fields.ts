// New bin, group and set fields, with the properties Tableau gives them: all three are
// discrete dimensions. Add them with addField() from src/spec.
import type {
    BinField,
    DataSource,
    Field,
    GroupField,
    ParameterRef,
    SetDefinition,
    SetField,
    WithOptionalId,
} from '../../spec/index.ts';
import { isParameterRef } from './parameters.ts';

// "Sales (bin)", or "Sales (bin) 2" when that name is taken
export function freeFieldName(dataSource: DataSource, base: string): string {
    const taken = new Set(dataSource.fields.map((field) => field.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`.toLowerCase())) n++;
    return `${base} ${n}`;
}

// The checker of field names in the dialogs: what addField() would refuse, as a sentence
export function fieldNameError(
    dataSource: DataSource,
    name: string,
    exceptId?: string,
): string | undefined {
    const trimmed = name.trim();
    if (!trimmed) return 'Give the field a name';
    const clash = dataSource.fields.some(
        (field) => field.name === trimmed && field.id !== exceptId,
    );
    return clash ? `A field called “${trimmed}” already exists` : undefined;
}

const dimension = { role: 'dimension', kind: 'discrete', defaultAggregation: 'count' } as const;

export function canBin(field: Field): boolean {
    return (
        (field.dataType === 'integer' || field.dataType === 'float') &&
        field.source !== 'set' &&
        field.source !== 'bin'
    );
}

export function newBinField(
    of: Field,
    size: number | ParameterRef,
    name: string,
): WithOptionalId<BinField> {
    // Whole sizes of a whole-number field give whole-number bins
    const whole = of.dataType === 'integer' && !isParameterRef(size) && Number.isInteger(size);
    return {
        name: name.trim(),
        source: 'bin',
        of: of.id,
        size,
        dataType: whole ? 'integer' : 'float',
        ...dimension,
    };
}

export function canGroup(field: Field): boolean {
    return field.role === 'dimension' && field.source !== 'set';
}

export function newGroupField(
    of: Field,
    groups: GroupField['groups'],
    includeOther: boolean,
    name: string,
): WithOptionalId<GroupField> {
    return {
        name: name.trim(),
        source: 'group',
        of: of.id,
        groups: groups.filter((group) => group.members.length > 0),
        includeOther,
        dataType: 'string',
        ...dimension,
    };
}

export function canMakeSet(field: Field): boolean {
    return field.role === 'dimension' && field.source !== 'set';
}

export function newSetField(
    of: Field,
    definition: SetDefinition,
    name: string,
): WithOptionalId<SetField> {
    return {
        name: name.trim(),
        source: 'set',
        of: of.id,
        definition,
        dataType: 'boolean',
        ...dimension,
    };
}
