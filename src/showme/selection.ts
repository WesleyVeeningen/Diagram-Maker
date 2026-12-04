// What Show Me looks at: the fields already in the view plus the fields selected in the
// data pane, sorted into dimensions, dates, geographic fields and measures.
import {
    addDataSource,
    createWorkbook,
    isDateType,
    isGeneratedField,
    sheetPills,
    type DataSource,
    type Field,
    type FieldId,
    type GeoRole,
    type Sheet,
    type Workbook,
} from '../spec/index.ts';

// Geographic roles that name a place (and get generated latitude/longitude in a real map)
const placeRoles: GeoRole[] = ['country', 'state', 'county', 'city', 'postcode'];

// Place roles drawn as filled shapes instead of points
const polygonRoles: GeoRole[] = ['country', 'state', 'county', 'postcode'];

export interface Selection {
    // Every dimension, dates and geographic fields included, in the order they were found
    dimensions: Field[];
    // The date dimensions (also in `dimensions`)
    dates: Field[];
    // The geographic dimensions (also in `dimensions`)
    geos: Field[];
    measures: Field[];
}

export function isDateDimension(field: Field): boolean {
    return field.role === 'dimension' && isDateType(field.dataType);
}

export function isGeoDimension(field: Field): boolean {
    if (field.role !== 'dimension' || !field.geoRole) return false;
    return placeRoles.includes(field.geoRole);
}

export function isLatLong(field: Field): boolean {
    return field.geoRole === 'latitude' || field.geoRole === 'longitude';
}

export function isPolygonGeo(field: Field | undefined): boolean {
    return field?.geoRole !== undefined && polygonRoles.includes(field.geoRole);
}

// The fields Show Me counts: the ones in the view (Rows, Columns, the Marks cards and
// Measure Values, not Pages) followed by the selected ones. Each field counts once and by
// its own role, so CNT(Customer) still counts as a dimension.
export function collectFields(selected: FieldId[], sheet: Sheet, fields: Field[]): Field[] {
    const inView = sheetPills(sheet)
        .filter((located) => located.location.shelf !== 'pages')
        .map((located) => located.pill.field);

    const result: Field[] = [];
    for (const id of [...inView, ...selected]) {
        if (isGeneratedField(id)) continue;
        if (result.some((field) => field.id === id)) continue;
        const field = fields.find((f) => f.id === id);
        if (field) result.push(field);
    }
    return result;
}

export function classify(fields: Field[]): Selection {
    return {
        dimensions: fields.filter((field) => field.role === 'dimension' && !isLatLong(field)),
        dates: fields.filter(isDateDimension),
        geos: fields.filter(isGeoDimension),
        // Latitude and longitude place marks on a map; they don't count as measures
        measures: fields.filter((field) => field.role === 'measure' && !isLatLong(field)),
    };
}

// The spec helpers work on a whole workbook, so wrap one sheet and its fields in a small
// workbook of its own
export function scratchDataSource(id: string, fields: Field[]): DataSource {
    return {
        id,
        name: 'Show Me',
        connection: { kind: 'file', fileName: 'showme.csv', format: 'csv', embedded: false },
        extractFilters: [],
        dataSourceFilters: [],
        transforms: [],
        fields,
        hierarchies: [],
        weekStart: 'sunday',
    };
}

export function scratchWorkbook(sheet: Sheet, fields: Field[]): Workbook {
    const workbook = addDataSource(createWorkbook(), scratchDataSource(sheet.dataSourceId, fields));
    return { ...workbook, sheets: [sheet], order: [sheet.id] };
}
