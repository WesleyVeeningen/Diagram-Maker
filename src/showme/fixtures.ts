// Shared setup for the showme tests. Not exported from index.ts.
import {
    emptySheet,
    ordersDataSource,
    type DataSource,
    type Field,
    type Sheet,
} from '../spec/index.ts';
import { ordersWorkbook } from '../spec/examples/orders.ts';
import { deepFreeze } from '../spec/testing.ts';

function withGeoRole(field: Field): Field {
    if (field.id === 'state') return { ...field, geoRole: 'state' };
    if (field.id === 'city') return { ...field, geoRole: 'city' };
    return field;
}

function coordinate(id: 'latitude' | 'longitude', name: string): Field {
    return {
        id,
        name,
        source: 'column',
        column: id,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'avg',
        geoRole: id,
    };
}

// The orders fields with State and City as places, latitude/longitude and bins of Sales
export const fields: Field[] = [
    ...ordersDataSource.fields.map(withGeoRole),
    coordinate('latitude', 'Latitude'),
    coordinate('longitude', 'Longitude'),
    {
        id: 'sales_bin',
        name: 'Sales (bin)',
        source: 'bin',
        of: 'sales',
        size: 100,
        dataType: 'float',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'countd',
    },
];

export const dataSource: DataSource = { ...ordersDataSource, fields };

// The same fields without latitude and longitude
export const fieldsWithoutCoordinates = fields.filter(
    (field) => field.geoRole !== 'latitude' && field.geoRole !== 'longitude',
);

// A blank sheet on the orders data source, frozen so mutating it fails loudly
export function blankSheet(parts: Partial<Sheet> = {}): Sheet {
    return deepFreeze({ ...emptySheet('sheet1', 'Sheet 1', 'orders'), ...parts });
}

// A workbook around one sheet, for validate()
export function workbookWith(sheet: Sheet) {
    return ordersWorkbook([sheet], dataSource);
}
