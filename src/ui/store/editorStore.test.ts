import { addFieldToShelf, addSheet, setMarkType } from '../../spec/index.ts';
import { blankWorkbook, sheetOf } from '../../spec/testing.ts';
import { createEditorStore, type Command } from './editorStore.ts';

const addRegion: Command = {
    label: 'Add Region to Rows',
    apply: (wb) => addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' }),
};

describe('editor store', () => {
    it('runs a command and records an undo step', () => {
        const store = createEditorStore(blankWorkbook());
        expect(store.getState().dispatch(addRegion)).toBe(true);
        expect(sheetOf(store.getState().workbook).rows).toEqual([{ id: 'p1', field: 'region' }]);
        expect(store.getState().history.past).toHaveLength(1);
        expect(store.getState().lastChange).toBe('Add Region to Rows');
    });

    it('skips commands that change nothing', () => {
        const store = createEditorStore(blankWorkbook());
        // Setting the mark type it already has returns the same workbook
        const noop: Command = {
            label: 'Mark type',
            apply: (wb) => setMarkType(wb, 'sheet1', 'auto'),
        };
        expect(store.getState().dispatch(noop)).toBe(false);
        expect(store.getState().history.past).toEqual([]);
    });

    it('undo and redo bring back the workbook and the active sheet', () => {
        const store = createEditorStore(blankWorkbook());
        const before = store.getState().workbook;
        store.getState().dispatch({
            label: 'Add sheet',
            apply: (wb) => addSheet(wb, { dataSourceId: 'orders', id: 'sheet2', name: 'Sheet 2' }),
            select: (wb) => wb.order[wb.order.length - 1],
        });
        expect(store.getState().activeId).toBe('sheet2');

        store.getState().undo();
        expect(store.getState().workbook).toBe(before);
        expect(store.getState().activeId).toBe('sheet1');
        expect(store.getState().lastChange).toBe('Undo Add sheet');

        store.getState().redo();
        expect(store.getState().activeId).toBe('sheet2');
        expect(store.getState().lastChange).toBe('Redo Add sheet');
    });

    it('merges quick steps with the same key', () => {
        let clock = 0;
        const store = createEditorStore(blankWorkbook(), { now: () => clock });
        store.getState().dispatch({ ...addRegion, mergeKey: 'k' });
        clock = 100;
        store.getState().dispatch({
            label: 'Add Sales',
            mergeKey: 'k',
            apply: (wb) => addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }),
        });
        expect(store.getState().history.past).toHaveLength(1);
        store.getState().undo();
        expect(sheetOf(store.getState().workbook).rows).toEqual([]);
        expect(sheetOf(store.getState().workbook).columns).toEqual([]);
    });

    it('ignores unknown sheets in setActive', () => {
        const store = createEditorStore(blankWorkbook());
        store.getState().setActive('nope');
        expect(store.getState().activeId).toBe('sheet1');
    });
});
