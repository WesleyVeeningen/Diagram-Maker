import { MEASURE_NAMES, MEASURE_VALUES } from '../resolve.ts';
import { blankWorkbook, expectValid, sheetOf } from '../testing.ts';
import type { Workbook } from '../workbook.ts';
import {
    addFieldToShelf,
    drillDown,
    drillUp,
    moveField,
    removeField,
    swapRowsColumns,
} from './shelves.ts';
import { addHierarchy } from './fields.ts';
import { setDualAxis } from './pills.ts';
import { addMeasureLayer } from './marks.ts';

// Columns Category, Rows SUM(Sales), SUM(Profit)
function barWorkbook(): Workbook {
    let wb = blankWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'category', { shelf: 'columns' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
    wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'rows' });
    return wb;
}

describe('addFieldToShelf', () => {
    it('adds a dimension as a plain pill and a measure with its default aggregation', () => {
        const wb = barWorkbook();
        const sheet = sheetOf(wb);
        expect(sheet.columns).toEqual([{ id: 'p1', field: 'category' }]);
        expect(sheet.rows).toEqual([
            { id: 'p2', field: 'sales', aggregation: 'sum' },
            { id: 'p3', field: 'profit', aggregation: 'sum' },
        ]);
        expectValid(wb);
    });

    it('brings dates in as the discrete YEAR part', () => {
        const wb = addFieldToShelf(blankWorkbook(), 'sheet1', 'order_date', { shelf: 'columns' });
        expect(sheetOf(wb).columns[0].date).toEqual({ mode: 'part', part: 'year' });
    });

    it('uses the given options', () => {
        const wb = addFieldToShelf(
            blankWorkbook(),
            'sheet1',
            'order_date',
            { shelf: 'columns' },
            {
                id: 'month',
                date: { mode: 'trunc', level: 'month' },
            },
        );
        expect(sheetOf(wb).columns[0]).toEqual({
            id: 'month',
            field: 'order_date',
            date: { mode: 'trunc', level: 'month' },
        });
    });

    it('converts a dimension to a measure when asked', () => {
        const wb = addFieldToShelf(
            blankWorkbook(),
            'sheet1',
            'customer_name',
            { shelf: 'rows' },
            {
                role: 'measure',
            },
        );
        expect(sheetOf(wb).rows[0]).toEqual({
            id: 'p1',
            field: 'customer_name',
            role: 'measure',
            aggregation: 'countd',
        });
    });

    it('inserts at an index', () => {
        let wb = barWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'columns', index: 0 });
        expect(sheetOf(wb).columns.map((p) => p.field)).toEqual(['segment', 'category']);
    });

    it('replaces the pill on a single-slot encoding and appends on a list encoding', () => {
        let wb = barWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'marks', encoding: 'color' });
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'marks', encoding: 'color' });
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'marks', encoding: 'detail' });
        wb = addFieldToShelf(wb, 'sheet1', 'city', { shelf: 'marks', encoding: 'detail' });
        const { encodings } = sheetOf(wb).layers[0];
        expect(encodings.color?.field).toBe('region');
        expect(encodings.detail.map((p) => p.field)).toEqual(['region', 'city']);
        expectValid(wb);
    });

    it('accepts Measure Names and Measure Values', () => {
        let wb = blankWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', MEASURE_NAMES, { shelf: 'columns' });
        wb = addFieldToShelf(wb, 'sheet1', MEASURE_VALUES, { shelf: 'marks', encoding: 'label' });
        wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'measureValues' });
        wb = addFieldToShelf(wb, 'sheet1', 'customer_name', { shelf: 'measureValues' });
        const sheet = sheetOf(wb);
        expect(sheet.columns[0]).toEqual({ id: 'p1', field: MEASURE_NAMES });
        // Everything on Measure Values becomes a measure
        expect(sheet.measureValues[1]).toEqual({
            id: 'p4',
            field: 'customer_name',
            role: 'measure',
            aggregation: 'countd',
        });
        expectValid(wb);
    });

    it('leaves the input untouched and shares unchanged parts', () => {
        const before = barWorkbook();
        const after = addFieldToShelf(before, 'sheet1', 'region', { shelf: 'rows', index: 0 });
        expect(after).not.toBe(before);
        expect(after.dataSources).toBe(before.dataSources);
        expect(sheetOf(after).columns).toBe(sheetOf(before).columns);
        expect(sheetOf(after).layers).toBe(sheetOf(before).layers);
    });

    it('throws on unknown sheets, fields, layers and taken ids', () => {
        const wb = barWorkbook();
        expect(() => addFieldToShelf(wb, 'nope', 'region', { shelf: 'rows' })).toThrow(
            'Unknown sheet',
        );
        expect(() => addFieldToShelf(wb, 'sheet1', 'nope', { shelf: 'rows' })).toThrow(
            'Unknown field',
        );
        expect(() =>
            addFieldToShelf(wb, 'sheet1', 'region', {
                shelf: 'marks',
                encoding: 'color',
                layerId: 'x',
            }),
        ).toThrow('Unknown marks layer');
        expect(() =>
            addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' }),
        ).toThrow('already used');
        expect(() =>
            addFieldToShelf(wb, 'sheet1', MEASURE_VALUES, { shelf: 'measureValues' }),
        ).toThrow();
    });
});

describe('removeField', () => {
    it('removes a pill from a shelf or the Marks card', () => {
        let wb = barWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'marks', encoding: 'color' });
        wb = removeField(wb, 'sheet1', 'p2');
        wb = removeField(wb, 'sheet1', 'p4');
        const sheet = sheetOf(wb);
        expect(sheet.rows.map((p) => p.id)).toEqual(['p3']);
        expect(sheet.layers[0].encodings.color).toBeUndefined();
        expect('color' in sheet.layers[0].encodings).toBe(false);
        expectValid(wb);
    });

    it("drops the measure's own Marks card and a dual axis that lost its partner", () => {
        let wb = barWorkbook();
        wb = setDualAxis(wb, 'sheet1', 'p3', true);
        wb = addMeasureLayer(wb, 'sheet1', 'p3');
        expect(sheetOf(wb).layers).toHaveLength(2);

        // Removing Sales leaves Profit first on Rows: no partner, no dual axis
        const withoutSales = removeField(wb, 'sheet1', 'p2');
        expect(sheetOf(withoutSales).rows[0].dualAxis).toBeUndefined();
        expect(sheetOf(withoutSales).layers).toHaveLength(2);

        const withoutProfit = removeField(wb, 'sheet1', 'p3');
        expect(sheetOf(withoutProfit).layers).toHaveLength(1);
        expectValid(withoutSales);
        expectValid(withoutProfit);
    });

    it('throws for an unknown pill', () => {
        expect(() => removeField(barWorkbook(), 'sheet1', 'nope')).toThrow('Unknown pill');
    });
});

describe('moveField', () => {
    it('moves a pill to another shelf and keeps its id and settings', () => {
        const wb = moveField(barWorkbook(), 'sheet1', 'p2', { shelf: 'columns' });
        const sheet = sheetOf(wb);
        expect(sheet.columns).toEqual([
            { id: 'p1', field: 'category' },
            { id: 'p2', field: 'sales', aggregation: 'sum' },
        ]);
        expect(sheet.rows.map((p) => p.id)).toEqual(['p3']);
    });

    it('reorders within a shelf', () => {
        const wb = moveField(barWorkbook(), 'sheet1', 'p3', { shelf: 'rows', index: 0 });
        expect(sheetOf(wb).rows.map((p) => p.id)).toEqual(['p3', 'p2']);
    });

    it('moves onto the Marks card and replaces a single-slot pill', () => {
        let wb = barWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'marks', encoding: 'color' });
        wb = moveField(wb, 'sheet1', 'p1', { shelf: 'marks', encoding: 'color' });
        const sheet = sheetOf(wb);
        expect(sheet.columns).toEqual([]);
        expect(sheet.layers[0].encodings.color).toEqual({ id: 'p1', field: 'category' });
    });

    it('returns the same workbook when dropped where it started', () => {
        let wb = barWorkbook();
        expect(moveField(wb, 'sheet1', 'p2', { shelf: 'rows', index: 0 })).toBe(wb);
        wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'marks', encoding: 'color' });
        expect(moveField(wb, 'sheet1', 'p4', { shelf: 'marks', encoding: 'color' })).toBe(wb);
    });

    it('breaks the dual axis of the moved pill', () => {
        let wb = setDualAxis(barWorkbook(), 'sheet1', 'p3', true);
        wb = moveField(wb, 'sheet1', 'p3', { shelf: 'rows', index: 0 });
        expect(sheetOf(wb).rows.every((p) => !p.dualAxis)).toBe(true);
        expectValid(wb);
    });

    it('throws for an unknown pill', () => {
        expect(() => moveField(barWorkbook(), 'sheet1', 'nope', { shelf: 'rows' })).toThrow();
    });
});

describe('swapRowsColumns', () => {
    it('swaps the shelves and the Show Empty settings', () => {
        const before = barWorkbook();
        const after = swapRowsColumns(before, 'sheet1');
        expect(sheetOf(after).rows).toBe(sheetOf(before).columns);
        expect(sheetOf(after).columns).toBe(sheetOf(before).rows);
    });

    it('does nothing on an empty sheet', () => {
        const wb = blankWorkbook();
        expect(swapRowsColumns(wb, 'sheet1')).toBe(wb);
    });
});

describe('drillDown and drillUp', () => {
    function withHierarchy() {
        let wb = blankWorkbook();
        wb = addHierarchy(wb, 'orders', {
            name: 'Product',
            levels: ['category', 'sub_category', 'product'],
        });
        wb = addFieldToShelf(wb, 'sheet1', 'category', { shelf: 'rows' });
        wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' });
        return wb;
    }

    it('adds the next hierarchy level right after the pill', () => {
        let wb = drillDown(withHierarchy(), 'sheet1', 'p1');
        expect(sheetOf(wb).rows.map((p) => p.field)).toEqual(['category', 'sub_category']);
        wb = drillDown(wb, 'sheet1', 'p3');
        expect(sheetOf(wb).rows.map((p) => p.field)).toEqual([
            'category',
            'sub_category',
            'product',
        ]);
        expectValid(wb);
    });

    it('does nothing when already drilled down', () => {
        const wb = drillDown(withHierarchy(), 'sheet1', 'p1');
        expect(drillDown(wb, 'sheet1', 'p1')).toBe(wb);
    });

    it('drills through date levels, keeping part or truncation', () => {
        let wb = addFieldToShelf(blankWorkbook(), 'sheet1', 'order_date', { shelf: 'columns' });
        wb = drillDown(wb, 'sheet1', 'p1');
        wb = drillDown(wb, 'sheet1', 'p2');
        expect(sheetOf(wb).columns.map((p) => p.date)).toEqual([
            { mode: 'part', part: 'year' },
            { mode: 'part', part: 'quarter' },
            { mode: 'part', part: 'month' },
        ]);

        let trunc = addFieldToShelf(
            blankWorkbook(),
            'sheet1',
            'order_date',
            { shelf: 'columns' },
            {
                date: { mode: 'trunc', level: 'month' },
            },
        );
        trunc = drillDown(trunc, 'sheet1', 'p1');
        expect(sheetOf(trunc).columns[1].date).toEqual({ mode: 'trunc', level: 'day' });
    });

    it('refuses to drill below the last level or outside a hierarchy', () => {
        const day = addFieldToShelf(
            blankWorkbook(),
            'sheet1',
            'order_date',
            { shelf: 'rows' },
            {
                date: { mode: 'part', part: 'day' },
            },
        );
        expect(() => drillDown(day, 'sheet1', 'p1')).toThrow('no level below');
        const region = addFieldToShelf(blankWorkbook(), 'sheet1', 'region', { shelf: 'rows' });
        expect(() => drillDown(region, 'sheet1', 'p1')).toThrow('no level below');
        const color = addFieldToShelf(withHierarchy(), 'sheet1', 'category', {
            shelf: 'marks',
            encoding: 'color',
        });
        expect(() => drillDown(color, 'sheet1', 'p3')).toThrow('only works');
    });

    it('drills up by removing the deeper levels after the pill', () => {
        let wb = drillDown(withHierarchy(), 'sheet1', 'p1');
        wb = drillDown(wb, 'sheet1', 'p3');
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' });
        const up = drillUp(wb, 'sheet1', 'p1');
        expect(sheetOf(up).rows.map((p) => p.field)).toEqual(['category', 'region']);
        expect(drillUp(up, 'sheet1', 'p1')).toBe(up);
        expect(() => drillUp(up, 'sheet1', 'p5')).toThrow('not part of a hierarchy');
    });

    it('drills up through dates', () => {
        let wb = addFieldToShelf(blankWorkbook(), 'sheet1', 'order_date', { shelf: 'columns' });
        wb = drillDown(wb, 'sheet1', 'p1');
        wb = drillDown(wb, 'sheet1', 'p2');
        wb = drillUp(wb, 'sheet1', 'p2');
        expect(sheetOf(wb).columns.map((p) => p.id)).toEqual(['p1', 'p2']);
    });
});
