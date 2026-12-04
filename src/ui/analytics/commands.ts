// Store commands for the Analytics pane. Each drop, edit or removal is one command, so one
// undo step. Adding and removing use the spec helpers; editing an item and the subtotal
// switch are plain immutable updates of the sheet, since src/spec has no helper for them.
import {
    addAnalyticsItem,
    removeAnalyticsItem,
    setTotals,
    type AnalyticsItem,
    type DataSource,
    type Id,
    type Sheet,
    type Totals,
    type WithOptionalId,
    type Workbook,
} from '../../spec/index.ts';
import { pillText, pillTitle } from '../labels.ts';
import type { Command } from '../store/editorStore.ts';

export type NewItem = WithOptionalId<AnalyticsItem>;

function updateSheet(workbook: Workbook, sheetId: Id, update: (sheet: Sheet) => Sheet): Workbook {
    let changed = false;
    const sheets = workbook.sheets.map((sheet) => {
        if (sheet.id !== sheetId) return sheet;
        const next = update(sheet);
        if (next !== sheet) changed = true;
        return next;
    });
    return changed ? { ...workbook, sheets } : workbook;
}

// Adds one or more items in one step ("Median with Quartiles" is a line and a band)
export function addItemsCommand(sheetId: Id, label: string, items: NewItem[]): Command {
    return {
        label: `Add ${label}`,
        apply: (workbook) =>
            items.reduce((wb, item) => addAnalyticsItem(wb, sheetId, item), workbook),
    };
}

export function updateItemCommand(sheetId: Id, item: AnalyticsItem, label: string): Command {
    return {
        label: `Edit ${label}`,
        apply: (workbook) =>
            updateSheet(workbook, sheetId, (sheet) => {
                const index = sheet.analytics.findIndex((existing) => existing.id === item.id);
                if (index === -1) return sheet;
                if (JSON.stringify(sheet.analytics[index]) === JSON.stringify(item)) return sheet;
                const analytics = sheet.analytics.map((existing, i) =>
                    i === index ? item : existing,
                );
                return { ...sheet, analytics };
            }),
    };
}

export function removeItemCommand(sheetId: Id, itemId: Id, label: string): Command {
    return {
        label: `Remove ${label}`,
        apply: (workbook) => {
            const sheet = workbook.sheets.find((s) => s.id === sheetId);
            if (!sheet?.analytics.some((item) => item.id === itemId)) return workbook;
            return removeAnalyticsItem(workbook, sheetId, itemId);
        },
    };
}

export function totalsCommand(sheetId: Id, label: string, changes: Partial<Totals>): Command {
    return { label, apply: (workbook) => setTotals(workbook, sheetId, changes) };
}

// Subtotals on every header level of Rows and Columns that has one inside it
export function subtotalsCommand(sheetId: Id, on: boolean, pillIds: Id[]): Command {
    return {
        label: on ? 'Add all subtotals' : 'Remove all subtotals',
        apply: (workbook) =>
            updateSheet(workbook, sheetId, (sheet) => {
                let changed = false;
                const flip = (shelf: Sheet['rows']) =>
                    shelf.map((pill) => {
                        if (!pillIds.includes(pill.id) || Boolean(pill.subtotals) === on)
                            return pill;
                        changed = true;
                        const next = { ...pill };
                        if (on) next.subtotals = true;
                        else delete next.subtotals;
                        return next;
                    });
                const rows = flip(sheet.rows);
                const columns = flip(sheet.columns);
                return changed ? { ...sheet, rows, columns } : sheet;
            }),
    };
}

// Removing "Totals" from the view: grand totals off and every subtotal off, one step
export function clearTotalsCommand(sheet: Sheet): Command {
    const pills = [...sheet.rows, ...sheet.columns].map((pill) => pill.id);
    return {
        label: 'Remove totals',
        apply: (workbook) =>
            subtotalsCommand(sheet.id, false, pills).apply(
                setTotals(workbook, sheet.id, { columnGrandTotals: false, rowGrandTotals: false }),
            ),
    };
}

// Captions of the pills on Rows and Columns, like "SUM(Sales)"
export function pillCaptions(sheet: Sheet, dataSource: DataSource): Record<Id, string> {
    const captions: Record<Id, string> = {};
    for (const pill of [...sheet.rows, ...sheet.columns])
        captions[pill.id] = pillTitle(pillText(pill, dataSource));
    return captions;
}
