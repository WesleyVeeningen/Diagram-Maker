import { describe, expect, it } from 'vitest';
import { addFieldToShelf, addMeasureLayer, setMarkType, type Workbook } from '../../spec/index.ts';
import { mockDataSource, mockWorkbook } from '../mockWorkbook.ts';
import { activeLayerId, cardStore } from './cardState.ts';
import {
    cardTabs,
    currentCard,
    encodedPills,
    resolvedMarkType,
    visibleEncodings,
} from './cards.ts';

const sheetOf = (wb: Workbook) => wb.sheets[0];

// Region on Rows, SUM(Sales) on Columns: a bar chart
function salesByRegion(): Workbook {
    let wb = mockWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }, { id: 'p2' });
    return wb;
}

describe('cardTabs', () => {
    it('has only All while there is one measure', () => {
        const tabs = cardTabs(sheetOf(salesByRegion()), mockDataSource);
        expect(tabs.map((t) => t.title)).toEqual(['All']);
    });

    it('has only All for a scatter plot: one measure on each shelf', () => {
        const wb = addFieldToShelf(salesByRegion(), 'sheet1', 'profit', { shelf: 'rows' });
        expect(cardTabs(sheetOf(wb), mockDataSource).map((t) => t.title)).toEqual(['All']);
    });

    it('adds a tab per measure on Rows and Columns once there are two', () => {
        let wb = salesByRegion();
        wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'columns' }, { id: 'p3' });
        const tabs = cardTabs(sheetOf(wb), mockDataSource);
        expect(tabs.map((t) => t.title)).toEqual(['All', 'SUM(Sales)', 'SUM(Profit)']);
        // Neither measure has a card of its own yet
        expect(tabs.slice(1).map((t) => t.layer)).toEqual([undefined, undefined]);

        wb = addMeasureLayer(wb, 'sheet1', 'p3', { id: 'l9' });
        const withOwn = cardTabs(sheetOf(wb), mockDataSource);
        expect(withOwn[2].layer?.id).toBe('l9');
        expect(currentCard(withOwn, 'p3').title).toBe('SUM(Profit)');
        // A tab that went away falls back to All
        expect(currentCard(withOwn, 'gone').tab).toBe('all');
    });
});

describe('activeLayerId', () => {
    it('sends drops to the open card, or the first card when the measure has none', () => {
        let wb = salesByRegion();
        wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'columns' }, { id: 'p3' });
        const first = sheetOf(wb).layers[0].id;
        expect(activeLayerId(sheetOf(wb), 'p3')).toBe(first);

        wb = addMeasureLayer(wb, 'sheet1', 'p3', { id: 'l9' });
        expect(activeLayerId(sheetOf(wb), 'p3')).toBe('l9');
        expect(activeLayerId(sheetOf(wb), 'all')).toBe(first);

        // Without a tab argument it reads the card store
        cardStore.getState().setTab('sheet1', 'p3');
        expect(activeLayerId(sheetOf(wb))).toBe('l9');
        cardStore.getState().setTab('sheet1', 'all');
    });
});

describe('resolvedMarkType and visibleEncodings', () => {
    it('resolves Automatic with the Show Me rule', () => {
        const sheet = sheetOf(salesByRegion());
        expect(sheet.layers[0].markType).toBe('auto');
        expect(resolvedMarkType(sheet, mockDataSource, sheet.layers[0])).toBe('bar');
    });

    it('offers Shape only for shapes and Path for lines', () => {
        let wb = salesByRegion();
        const encodings = () => {
            const sheet = sheetOf(wb);
            return visibleEncodings(sheet, mockDataSource, sheet.layers[0]);
        };
        expect(encodings()).toEqual(['color', 'size', 'label', 'detail', 'tooltip']);
        wb = setMarkType(wb, 'sheet1', 'shape');
        expect(encodings()).toContain('shape');
        wb = setMarkType(wb, 'sheet1', 'line');
        expect(encodings()).toContain('path');
        expect(encodings()).not.toContain('shape');
    });
});

describe('encodedPills', () => {
    it('lists single encodings before the lists, in drop target order', () => {
        let wb = salesByRegion();
        const marks = (encoding: 'color' | 'label' | 'size') =>
            ({ shelf: 'marks', encoding }) as const;
        wb = addFieldToShelf(wb, 'sheet1', 'sales', marks('label'), { id: 'p5' });
        wb = addFieldToShelf(wb, 'sheet1', 'segment', marks('color'), { id: 'p6' });
        wb = addFieldToShelf(wb, 'sheet1', 'quantity', marks('size'), { id: 'p7' });
        const list = encodedPills(sheetOf(wb).layers[0]);
        expect(list.map((e) => `${e.encoding}:${e.pill.id}`)).toEqual([
            'color:p6',
            'size:p7',
            'label:p5',
        ]);
    });
});
