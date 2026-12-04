import { blankWorkbook } from '../../spec/testing.ts';
import { addFieldToShelf } from '../../spec/index.ts';
import {
    MERGE_WINDOW_MS,
    emptyHistory,
    record,
    redoStep,
    undoStep,
    type HistoryEntry,
} from './history.ts';

const wb0 = blankWorkbook();
const wb1 = addFieldToShelf(wb0, 'sheet1', 'region', { shelf: 'rows' });
const wb2 = addFieldToShelf(wb1, 'sheet1', 'sales', { shelf: 'columns' });

function step(before: typeof wb0, after: typeof wb0, at: number, mergeKey?: string): HistoryEntry {
    return {
        label: 'Step',
        mergeKey,
        at,
        before: { workbook: before, activeId: 'sheet1' },
        after: { workbook: after, activeId: 'sheet1' },
    };
}

describe('history', () => {
    it('undoes and redoes in order', () => {
        let history = record(emptyHistory(), step(wb0, wb1, 0));
        history = record(history, step(wb1, wb2, 1000));

        const undo1 = undoStep(history)!;
        expect(undo1.snapshot.workbook).toBe(wb1);
        const undo2 = undoStep(undo1.history)!;
        expect(undo2.snapshot.workbook).toBe(wb0);
        expect(undoStep(undo2.history)).toBeUndefined();

        const redo = redoStep(undo2.history)!;
        expect(redo.snapshot.workbook).toBe(wb1);
        expect(redo.history.future).toHaveLength(1);
    });

    it('drops the redo stack when a new step comes in', () => {
        let history = record(emptyHistory(), step(wb0, wb1, 0));
        history = undoStep(history)!.history;
        history = record(history, step(wb0, wb2, 10));
        expect(history.future).toEqual([]);
        expect(redoStep(history)).toBeUndefined();
    });

    it('merges steps with the same key inside the window', () => {
        let history = record(emptyHistory(), step(wb0, wb1, 0, 'size'));
        history = record(history, step(wb1, wb2, MERGE_WINDOW_MS, 'size'));
        expect(history.past).toHaveLength(1);
        expect(history.past[0].before.workbook).toBe(wb0);
        expect(history.past[0].after.workbook).toBe(wb2);
    });

    it('keeps steps apart outside the window or without a key', () => {
        const late = record(
            record(emptyHistory(), step(wb0, wb1, 0, 'size')),
            step(wb1, wb2, MERGE_WINDOW_MS + 1, 'size'),
        );
        expect(late.past).toHaveLength(2);
        const keyless = record(record(emptyHistory(), step(wb0, wb1, 0)), step(wb1, wb2, 1));
        expect(keyless.past).toHaveLength(2);
    });
});
