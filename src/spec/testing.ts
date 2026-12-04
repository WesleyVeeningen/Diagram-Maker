// Shared setup for the spec tests. Not exported from index.ts.
import { emptySheet } from './helpers/workbook.ts';
import { ordersDataSource, ordersWorkbook } from './examples/orders.ts';
import { validate } from './validate.ts';
import { workbookSchema, type Workbook } from './workbook.ts';

// The orders data source with one blank sheet ("sheet1"), frozen so a helper that mutates
// its input fails loudly
export function blankWorkbook(): Workbook {
    return deepFreeze(
        ordersWorkbook([emptySheet('sheet1', 'Sheet 1', 'orders')], ordersDataSource),
    );
}

export function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

// Passes the schema and validate() without diagnostics
export function expectValid(workbook: Workbook) {
    const parsed = workbookSchema.safeParse(workbook);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(validate(workbook)).toEqual([]);
}

export function sheetOf(workbook: Workbook, id = 'sheet1') {
    const sheet = workbook.sheets.find((s) => s.id === id);
    if (!sheet) throw new Error(`No sheet ${id}`);
    return sheet;
}
