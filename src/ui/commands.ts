// Commands for the pill menu, the top bar and the sheet tabs. Each one wraps a spec helper.
import {
    addDataSource,
    addSheet,
    createWorkbook,
    removeField,
    setAggregation,
    setMarkType,
    setPillRole,
    swapRowsColumns,
    toggleDiscreteContinuous,
    type Aggregation,
    type DataSource,
    type Id,
    type MarkType,
    type Role,
} from '../spec/index.ts';
import { aggregationLabels } from './labels.ts';
import type { Command } from './store/editorStore.ts';

export function aggregationCommand(
    sheetId: Id,
    pillId: Id,
    title: string,
    aggregation: Aggregation,
): Command {
    return {
        label: `Change ${title} to ${aggregationLabels[aggregation].name}`,
        apply: (wb) => setAggregation(wb, sheetId, pillId, aggregation),
    };
}

export function roleCommand(sheetId: Id, pillId: Id, title: string, role: Role): Command {
    return {
        label: `Make ${title} a ${role}`,
        apply: (wb) => setPillRole(wb, sheetId, pillId, role),
    };
}

export function kindCommand(sheetId: Id, pillId: Id, title: string, discrete: boolean): Command {
    return {
        label: `Make ${title} ${discrete ? 'discrete' : 'continuous'}`,
        apply: (wb) => toggleDiscreteContinuous(wb, sheetId, pillId),
    };
}

export function removePillCommand(sheetId: Id, pillId: Id, title: string): Command {
    return { label: `Remove ${title}`, apply: (wb) => removeField(wb, sheetId, pillId) };
}

export function swapCommand(sheetId: Id): Command {
    return { label: 'Swap Rows and Columns', apply: (wb) => swapRowsColumns(wb, sheetId) };
}

export function markTypeCommand(sheetId: Id, markType: MarkType, name: string): Command {
    return {
        label: `Change mark type to ${name}`,
        apply: (wb) => setMarkType(wb, sheetId, markType),
    };
}

export function addSheetCommand(dataSourceId: Id): Command {
    return {
        label: 'Add sheet',
        apply: (wb) => addSheet(wb, { dataSourceId }),
        select: (wb) => wb.order[wb.order.length - 1],
    };
}

// Opening a file starts a new workbook on it with one empty sheet. It is an undo step, so an
// accidental drop never loses the workbook that was open: undo brings it back.
export function openDataSourceCommand(dataSource: DataSource, fileName: string): Command {
    return {
        label: `Open ${fileName}`,
        apply: () =>
            addSheet(addDataSource(createWorkbook(), dataSource), {
                dataSourceId: dataSource.id,
                id: 'sheet1',
                name: 'Sheet 1',
            }),
        select: (wb) => wb.order[0],
    };
}
