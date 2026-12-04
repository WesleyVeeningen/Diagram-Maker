import { describe, expect, it } from 'vitest';
import { suggest } from '../../showme/index.ts';
import { addFieldToShelf, type Workbook } from '../../spec/index.ts';
import { mockDataSource, mockWorkbook } from '../mockWorkbook.ts';
import { createEditorStore } from '../store/editorStore.ts';
import {
    separateCardCommand,
    setMarkTypeCommand,
    shareCardCommand,
    showMeCommand,
} from './commands.ts';

function twoMeasures(): Workbook {
    let wb = mockWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }, { id: 'p2' });
    wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'columns' }, { id: 'p3' });
    return wb;
}

const sheet = (store: ReturnType<typeof createEditorStore>) => store.getState().workbook.sheets[0];

describe('Marks card commands', () => {
    it('changes the mark type of one card as an undo step', () => {
        const store = createEditorStore(twoMeasures());
        const first = sheet(store).layers[0].id;
        expect(store.getState().dispatch(setMarkTypeCommand('sheet1', first, 'circle'))).toBe(true);
        expect(sheet(store).layers[0].markType).toBe('circle');
        expect(store.getState().lastChange).toBe('Change mark type to Circle');
        // Picking the type it already has is no step
        expect(store.getState().dispatch(setMarkTypeCommand('sheet1', first, 'circle'))).toBe(
            false,
        );
        store.getState().undo();
        expect(sheet(store).layers[0].markType).toBe('auto');
    });

    it('gives a measure its own card and takes it away again', () => {
        const store = createEditorStore(twoMeasures());
        store.getState().dispatch(separateCardCommand('sheet1', 'p3', 'SUM(Profit)'));
        const own = sheet(store).layers.find((l) => l.pillId === 'p3')!;
        expect(own).toBeDefined();
        expect(store.getState().lastChange).toBe('Give SUM(Profit) its own marks');

        store.getState().dispatch(setMarkTypeCommand('sheet1', own.id, 'line'));
        expect(sheet(store).layers.map((l) => l.markType)).toEqual(['auto', 'line']);

        store.getState().dispatch(shareCardCommand('sheet1', own.id, 'SUM(Profit)'));
        expect(sheet(store).layers).toHaveLength(1);
    });
});

describe('showMeCommand', () => {
    it('rebuilds the sheet as the chart, and undo brings the old one back', () => {
        const store = createEditorStore(twoMeasures());
        const before = sheet(store);
        const pick = suggest([], before, mockDataSource.fields).find(
            (s) => s.chart === 'scatterPlot',
        )!;
        expect(pick.enabled).toBe(true);
        store.getState().dispatch(showMeCommand('sheet1', pick));
        expect(store.getState().lastChange).toBe(`Show Me ${pick.label}`);
        expect(sheet(store)).not.toBe(before);
        store.getState().undo();
        expect(sheet(store)).toBe(before);
    });

    it('adds no undo step when the view already is that chart', () => {
        const store = createEditorStore(twoMeasures());
        const pick = suggest([], sheet(store), mockDataSource.fields).find((s) => s.enabled)!;
        store.getState().dispatch(showMeCommand('sheet1', pick));
        const again = suggest([], sheet(store), mockDataSource.fields).find(
            (s) => s.chart === pick.chart,
        )!;
        expect(store.getState().dispatch(showMeCommand('sheet1', again))).toBe(false);
    });
});
