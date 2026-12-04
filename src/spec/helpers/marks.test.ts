import { blankWorkbook, expectValid, sheetOf } from '../testing.ts';
import type { Workbook } from '../workbook.ts';
import {
    addAnalyticsItem,
    addMeasureLayer,
    removeAnalyticsItem,
    removeMeasureLayer,
    setMarkType,
    setSheetOptions,
    setTotals,
} from './marks.ts';
import { setDualAxis } from './pills.ts';
import { addFieldToShelf } from './shelves.ts';

// Columns MONTH(Order Date) · Rows SUM(Sales) (p2), SUM(Profit) (p3) · Color Region (p4)
function workbook(): Workbook {
    let wb = blankWorkbook();
    wb = addFieldToShelf(
        wb,
        'sheet1',
        'order_date',
        { shelf: 'columns' },
        {
            date: { mode: 'trunc', level: 'month' },
        },
    );
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
    wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'rows' });
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'marks', encoding: 'color' });
    return wb;
}

describe('setMarkType', () => {
    it('changes the first Marks card by default', () => {
        const wb = setMarkType(workbook(), 'sheet1', 'line');
        expect(sheetOf(wb).layers[0].markType).toBe('line');
        expect(setMarkType(wb, 'sheet1', 'line')).toBe(wb);
    });

    it('changes a given Marks card', () => {
        let wb = addMeasureLayer(workbook(), 'sheet1', 'p3');
        wb = setMarkType(wb, 'sheet1', 'bar', 'l2');
        expect(sheetOf(wb).layers.map((l) => l.markType)).toEqual(['auto', 'bar']);
        expect(() => setMarkType(wb, 'sheet1', 'bar', 'nope')).toThrow('Unknown marks layer');
    });
});

describe('addMeasureLayer and removeMeasureLayer', () => {
    it('copies the first card with new pill ids, for a dual axis combo chart', () => {
        let wb = setDualAxis(workbook(), 'sheet1', 'p3', true);
        wb = addMeasureLayer(wb, 'sheet1', 'p3');
        const [shared, profit] = sheetOf(wb).layers;
        expect(profit).toEqual({
            id: 'l2',
            pillId: 'p3',
            markType: 'auto',
            encodings: { color: { id: 'p5', field: 'region' }, label: [], detail: [], tooltip: [] },
        });
        expect(shared.encodings.color?.id).toBe('p4');
        expectValid(wb);
        expect(addMeasureLayer(wb, 'sheet1', 'p3')).toBe(wb);

        wb = removeMeasureLayer(wb, 'sheet1', 'l2');
        expect(sheetOf(wb).layers).toHaveLength(1);
    });

    it('refuses pills off Rows/Columns and removing the first card', () => {
        const wb = workbook();
        expect(() => addMeasureLayer(wb, 'sheet1', 'p4')).toThrow('Rows or Columns');
        expect(() => removeMeasureLayer(wb, 'sheet1', 'l1')).toThrow('first Marks card');
        expect(() => removeMeasureLayer(wb, 'sheet1', 'nope')).toThrow('Unknown marks layer');
    });
});

describe('setSheetOptions and setTotals', () => {
    it('changes options and returns the same workbook when nothing changes', () => {
        const wb = setSheetOptions(workbook(), 'sheet1', { showEmptyColumns: true, stack: 'off' });
        expect(sheetOf(wb).options).toEqual({
            showEmptyRows: false,
            showEmptyColumns: true,
            stack: 'off',
            aggregateMeasures: true,
        });
        expect(setSheetOptions(wb, 'sheet1', { stack: 'off' })).toBe(wb);
    });

    it('changes totals', () => {
        const wb = setTotals(workbook(), 'sheet1', { columnGrandTotals: true, using: 'avg' });
        expect(sheetOf(wb).totals.columnGrandTotals).toBe(true);
        expect(sheetOf(wb).totals.using).toBe('avg');
        expect(setTotals(wb, 'sheet1', { using: 'avg' })).toBe(wb);
    });
});

describe('addAnalyticsItem and removeAnalyticsItem', () => {
    it('adds and removes a reference line', () => {
        let wb = addAnalyticsItem(workbook(), 'sheet1', {
            kind: 'referenceLine',
            scope: 'pane',
            axisPillId: 'p2',
            value: { source: 'constant', value: 1000 },
            label: { mode: 'value' },
        });
        expect(sheetOf(wb).analytics[0].id).toBe('a1');
        expectValid(wb);
        wb = removeAnalyticsItem(wb, 'sheet1', 'a1');
        expect(sheetOf(wb).analytics).toEqual([]);
        expect(() => removeAnalyticsItem(wb, 'sheet1', 'a1')).toThrow('Unknown analytics item');
    });
});
