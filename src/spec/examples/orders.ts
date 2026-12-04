// The orders fixture (fixtures/orders.csv) as a data source, the way src/data would infer
// it: text and dates are dimensions, numbers are SUM measures. Field ids are the column names.
import type { DataSource, Field } from '../dataSource.ts';
import type { Sheet } from '../sheet.ts';
import { CURRENT_VERSION, type Workbook } from '../workbook.ts';
import { emptySheet } from '../helpers/workbook.ts';

function dimension(column: string, name: string, dataType: 'string' | 'date' = 'string'): Field {
    return {
        id: column,
        name,
        source: 'column',
        column,
        dataType,
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: dataType === 'date' ? 'max' : 'countd',
    };
}

function measure(column: string, name: string, dataType: 'integer' | 'float'): Field {
    return {
        id: column,
        name,
        source: 'column',
        column,
        dataType,
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: column === 'discount' ? 'avg' : 'sum',
    };
}

export const ordersDataSource: DataSource = {
    id: 'orders',
    name: 'Orders',
    connection: { kind: 'file', fileName: 'orders.csv', format: 'csv', embedded: false },
    extractFilters: [],
    dataSourceFilters: [],
    transforms: [],
    fields: [
        dimension('order_id', 'Order ID'),
        dimension('order_date', 'Order Date', 'date'),
        dimension('ship_date', 'Ship Date', 'date'),
        dimension('customer_name', 'Customer Name'),
        dimension('region', 'Region'),
        dimension('state', 'State'),
        dimension('city', 'City'),
        dimension('category', 'Category'),
        dimension('sub_category', 'Sub-Category'),
        dimension('segment', 'Segment'),
        dimension('product', 'Product'),
        measure('sales', 'Sales', 'float'),
        measure('quantity', 'Quantity', 'integer'),
        measure('discount', 'Discount', 'float'),
        measure('profit', 'Profit', 'float'),
    ],
    hierarchies: [],
    weekStart: 'sunday',
};

// A blank sheet on the orders data source, with the given parts filled in
export function ordersSheet(id: string, name: string, parts: Partial<Sheet>): Sheet {
    return { ...emptySheet(id, name, 'orders'), ...parts };
}

// A workbook with just the orders data source and these sheets
export function ordersWorkbook(
    sheets: Sheet[],
    dataSource: DataSource = ordersDataSource,
): Workbook {
    return {
        version: CURRENT_VERSION,
        dataSources: [dataSource],
        parameters: [],
        sheets,
        dashboards: [],
        order: sheets.map((sheet) => sheet.id),
    };
}
