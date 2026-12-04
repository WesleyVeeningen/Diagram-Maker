// Small lookups the editor needs everywhere: the sheet on screen and its data source.
import {
    findDataSource,
    findSheet,
    type DataSource,
    type Sheet,
    type Workbook,
} from '../spec/index.ts';

export function sheetSource(workbook: Workbook, sheet: Sheet): DataSource {
    const dataSource = findDataSource(workbook, sheet.dataSourceId);
    if (!dataSource) throw new Error(`Unknown data source "${sheet.dataSourceId}"`);
    return dataSource;
}

// The active sheet, or undefined when a dashboard (or nothing) is on screen
export function activeSheet(workbook: Workbook, activeId: string): Sheet | undefined {
    return findSheet(workbook, activeId);
}
