// Read-only lookups over a workbook, and the default rules for pills.
// Every module asks these functions instead of re-implementing the fallbacks.
import type { Aggregation, DataType, Id, Kind, Role } from './common.ts';
import type { DataSource, Field } from './dataSource.ts';
import type { EncodingName, MarksLayer, Pill, Sheet } from './sheet.ts';
import type { Workbook } from './workbook.ts';

// Generated fields every sheet has. They are never stored in a data source's field list.
// "$" can't start a stored field id (validate() checks it), so these never clash.
export const MEASURE_NAMES = '$measure_names';
export const MEASURE_VALUES = '$measure_values';

export function isGeneratedField(fieldId: Id): boolean {
    return fieldId === MEASURE_NAMES || fieldId === MEASURE_VALUES;
}

export function findDataSource(workbook: Workbook, id: Id): DataSource | undefined {
    return workbook.dataSources.find((dataSource) => dataSource.id === id);
}

export function findSheet(workbook: Workbook, id: Id): Sheet | undefined {
    return workbook.sheets.find((sheet) => sheet.id === id);
}

export function findField(dataSource: DataSource, id: Id): Field | undefined {
    return dataSource.fields.find((field) => field.id === id);
}

export function isDateType(dataType: DataType): boolean {
    return dataType === 'date' || dataType === 'datetime';
}

// Strings and booleans can only be discrete, unless they are counted (COUNT and COUNTD
// give numbers)
export function canBeContinuous(dataType: DataType, aggregation?: Aggregation): boolean {
    if (aggregation === 'count' || aggregation === 'countd') return true;
    return dataType !== 'string' && dataType !== 'boolean';
}

// Where a pill sits on a sheet
export type PillLocation =
    | { shelf: 'columns' | 'rows' | 'pages' | 'measureValues'; index: number }
    | { shelf: 'marks'; layerId: Id; encoding: EncodingName; index: number };

export interface LocatedPill {
    pill: Pill;
    location: PillLocation;
}

function encodingPills(layer: MarksLayer): LocatedPill[] {
    const list: LocatedPill[] = [];
    const { encodings } = layer;
    for (const encoding of ['color', 'size', 'shape', 'path', 'angle'] as const) {
        const pill = encodings[encoding];
        if (pill)
            list.push({
                pill,
                location: { shelf: 'marks', layerId: layer.id, encoding, index: 0 },
            });
    }
    for (const encoding of ['label', 'detail', 'tooltip'] as const) {
        encodings[encoding].forEach((pill, index) => {
            list.push({ pill, location: { shelf: 'marks', layerId: layer.id, encoding, index } });
        });
    }
    return list;
}

// Every pill on a sheet with its location: shelves first, then each Marks card
export function sheetPills(sheet: Sheet): LocatedPill[] {
    const list: LocatedPill[] = [];
    for (const shelf of ['columns', 'rows', 'pages', 'measureValues'] as const) {
        sheet[shelf].forEach((pill, index) => list.push({ pill, location: { shelf, index } }));
    }
    for (const layer of sheet.layers) list.push(...encodingPills(layer));
    return list;
}

export function findPill(sheet: Sheet, pillId: Id): LocatedPill | undefined {
    return sheetPills(sheet).find((located) => located.pill.id === pillId);
}

// A pill with every default filled in
export interface ResolvedPill {
    pill: Pill;
    // Undefined for Measure Names / Measure Values
    field?: Field;
    dataType: DataType;
    role: Role;
    kind: Kind;
    // Only for measures. Undefined for Measure Values (each measure has its own).
    aggregation?: Aggregation;
}

// The kind a pill gets when nothing overrides it:
// - a date part is discrete, a truncation or exact date is continuous
// - a pill converted to measure is continuous, converted to dimension is discrete
// - otherwise the field's own kind
export function defaultKind(pill: Pill, field: Field): Kind {
    if (pill.date) return pill.date.mode === 'part' ? 'discrete' : 'continuous';
    if (pill.role && pill.role !== field.role) {
        return pill.role === 'measure' ? 'continuous' : 'discrete';
    }
    return field.kind;
}

// Returns undefined when the pill's field doesn't exist in the data source
export function resolvePill(pill: Pill, dataSource: DataSource): ResolvedPill | undefined {
    if (pill.field === MEASURE_NAMES) {
        return { pill, dataType: 'string', role: 'dimension', kind: 'discrete' };
    }
    if (pill.field === MEASURE_VALUES) {
        return { pill, dataType: 'float', role: 'measure', kind: 'continuous' };
    }

    const field = findField(dataSource, pill.field);
    if (!field) return undefined;

    const role = pill.role ?? field.role;
    const kind = pill.kind ?? defaultKind(pill, field);
    const aggregation =
        role === 'measure' ? (pill.aggregation ?? field.defaultAggregation) : undefined;
    return { pill, field, dataType: field.dataType, role, kind, aggregation };
}
