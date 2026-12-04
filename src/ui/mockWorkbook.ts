// The workbook the editor opens with until file loading (#12) lands: the orders fixture's
// fields (fixtures/orders.csv) and one empty sheet. No data is read yet.
import {
    addDataSource,
    addSheet,
    createWorkbook,
    ordersDataSource,
    type DataSource,
    type Workbook,
} from '../spec/index.ts';

// Region, State and City are places, which gives them the map pin icon
const places: Record<string, 'state' | 'city' | undefined> = { state: 'state', city: 'city' };

export const mockDataSource: DataSource = {
    ...ordersDataSource,
    fields: ordersDataSource.fields.map((field) => {
        const geoRole = places[field.id];
        return geoRole ? { ...field, geoRole } : field;
    }),
};

export function mockWorkbook(): Workbook {
    const workbook = addDataSource(createWorkbook(), mockDataSource);
    return addSheet(workbook, { dataSourceId: mockDataSource.id, id: 'sheet1', name: 'Sheet 1' });
}
