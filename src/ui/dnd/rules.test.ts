import {
    addFieldToShelf,
    addFilter,
    addMeasureLayer,
    setMarkType,
    type Workbook,
} from '../../spec/index.ts';
import { expectValid, sheetOf } from '../../spec/testing.ts';
import { mockWorkbook } from '../mockWorkbook.ts';
import { canDrop, dropCommand, homeOf, type DragItem, type DropTarget } from './rules.ts';

const field = (fieldId: string): DragItem => ({ kind: 'field', fieldId });
const pill = (pillId: string): DragItem => ({ kind: 'pill', pillId });
const rows: DropTarget = { kind: 'shelf', shelf: 'rows' };
const columns: DropTarget = { kind: 'shelf', shelf: 'columns' };
const pages: DropTarget = { kind: 'shelf', shelf: 'pages' };

// Rows: Category (p1), Segment (p2), Region (p3) · Color: Sub-Category (p4)
function workbook(): Workbook {
    let wb = mockWorkbook();
    for (const [id, fieldId] of [
        ['p1', 'category'],
        ['p2', 'segment'],
        ['p3', 'region'],
    ]) {
        wb = addFieldToShelf(wb, 'sheet1', fieldId, { shelf: 'rows' }, { id });
    }
    return addFieldToShelf(
        wb,
        'sheet1',
        'sub_category',
        { shelf: 'marks', encoding: 'color' },
        { id: 'p4' },
    );
}

// Run the drop and return the new workbook
function drop(wb: Workbook, item: DragItem, target: DropTarget, slot?: number): Workbook {
    const result = dropCommand(item, target, slot, sheetOf(wb), wb);
    if (!result) throw new Error('Drop refused');
    const next = result.command.apply(wb);
    expectValid(next);
    return next;
}

const fieldsOn = (wb: Workbook, shelf: 'rows' | 'columns' | 'pages') =>
    sheetOf(wb)[shelf].map((p) => p.field);

describe('canDrop', () => {
    const wb = workbook();
    const sheet = sheetOf(wb);

    it('keeps measures and continuous pills off Pages', () => {
        expect(canDrop(field('sales'), pages, sheet, wb)).toBe('no');
        expect(canDrop(field('region'), pages, sheet, wb)).toBe('yes');
    });

    it('only lets pills and filters go back to the data pane', () => {
        expect(canDrop(field('region'), { kind: 'remove' }, sheet, wb)).toBe('no');
        expect(canDrop(pill('p1'), { kind: 'remove' }, sheet, wb)).toBe('yes');
        expect(canDrop({ kind: 'filter', filterId: 'f1' }, rows, sheet, wb)).toBe('no');
    });

    it('replaces the pill on a taken single encoding', () => {
        expect(canDrop(field('segment'), { kind: 'encoding', encoding: 'color' }, sheet, wb)).toBe(
            'replace',
        );
        expect(canDrop(field('segment'), { kind: 'encoding', encoding: 'detail' }, sheet, wb)).toBe(
            'yes',
        );
    });

    it('offers Shape only on shape marks, and only for discrete pills', () => {
        const shape: DropTarget = { kind: 'encoding', encoding: 'shape' };
        expect(canDrop(field('region'), shape, sheet, wb)).toBe('no');
        const shaped = setMarkType(wb, 'sheet1', 'shape');
        expect(canDrop(field('region'), shape, sheetOf(shaped), shaped)).toBe('yes');
        expect(canDrop(field('sales'), shape, sheetOf(shaped), shaped)).toBe('no');
    });
});

describe('dropCommand', () => {
    it('adds a field with the next pill id, so the UI can settle it', () => {
        const wb = workbook();
        const result = dropCommand(field('sales'), columns, undefined, sheetOf(wb), wb)!;
        expect(result.settleId).toBe('pill:p5');
        expect(result.command.label).toBe('Add SUM(Sales) to Columns');
        const next = result.command.apply(wb);
        expect(sheetOf(next).columns).toEqual([{ id: 'p5', field: 'sales', aggregation: 'sum' }]);
    });

    it('inserts at the slot and refuses what canDrop refuses', () => {
        const wb = workbook();
        expect(fieldsOn(drop(wb, field('city'), rows, 1), 'rows')).toEqual([
            'category',
            'city',
            'segment',
            'region',
        ]);
        expect(dropCommand(field('sales'), pages, undefined, sheetOf(wb), wb)).toBeUndefined();
    });

    it('counts slots with the dragged pill still in place', () => {
        const wb = workbook();
        // Category to the slot after Segment: it ends up second
        expect(fieldsOn(drop(wb, pill('p1'), rows, 2), 'rows')).toEqual([
            'segment',
            'category',
            'region',
        ]);
        // Region to the front
        expect(fieldsOn(drop(wb, pill('p3'), rows, 0), 'rows')).toEqual([
            'region',
            'category',
            'segment',
        ]);
        // Dropped where it already is: no change, so no undo step
        expect(drop(wb, pill('p2'), rows, 1)).toBe(wb);
        expect(drop(wb, pill('p2'), rows, 2)).toBe(wb);
    });

    it('moves a pill to another shelf and takes it off on remove', () => {
        const wb = workbook();
        const moved = drop(wb, pill('p2'), columns);
        expect(fieldsOn(moved, 'columns')).toEqual(['segment']);
        expect(fieldsOn(moved, 'rows')).toEqual(['category', 'region']);
        expect(fieldsOn(drop(wb, pill('p1'), { kind: 'remove' }), 'rows')).toEqual([
            'segment',
            'region',
        ]);
    });

    it('dropping a pill on its own encoding changes nothing', () => {
        const wb = workbook();
        expect(drop(wb, pill('p4'), { kind: 'encoding', encoding: 'color' })).toBe(wb);
    });

    it('adds a keep-everything filter and can remove it again', () => {
        const wb = workbook();
        const result = dropCommand(
            field('region'),
            { kind: 'filters' },
            undefined,
            sheetOf(wb),
            wb,
        )!;
        expect(result.settleId).toBe('filter:f1');
        const filtered = result.command.apply(wb);
        expectValid(filtered);
        expect(sheetOf(filtered).filters).toHaveLength(1);
        expect(sheetOf(filtered).filters[0]).toMatchObject({ id: 'f1', field: 'region' });

        const removed = drop(filtered, { kind: 'filter', filterId: 'f1' }, { kind: 'remove' });
        expect(sheetOf(removed).filters).toEqual([]);
    });
});

describe('encodings on a Marks card of their own', () => {
    // Region on Rows, Sales and Profit on Columns, Profit with its own card l9
    function twoCards(): Workbook {
        let wb = mockWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
        wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }, { id: 'p2' });
        wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'columns' }, { id: 'p3' });
        return addMeasureLayer(wb, 'sheet1', 'p3', { id: 'l9' });
    }

    it('drops a field on the card named by layerId', () => {
        const wb = drop(twoCards(), field('segment'), {
            kind: 'encoding',
            encoding: 'color',
            layerId: 'l9',
        });
        const [all, own] = sheetOf(wb).layers;
        expect(all.encodings.color).toBeUndefined();
        expect(own.encodings.color?.field).toBe('segment');
    });

    it('checks the encodings of that card and of the mark Automatic picks', () => {
        let wb = setMarkType(twoCards(), 'sheet1', 'shape', 'l9');
        const shape = (layerId?: string): DropTarget => ({
            kind: 'encoding',
            encoding: 'shape',
            layerId,
        });
        expect(canDrop(field('segment'), shape('l9'), sheetOf(wb), wb)).toBe('yes');
        expect(canDrop(field('segment'), shape(), sheetOf(wb), wb)).toBe('no');

        // Automatic resolves to a line for a continuous date: Path is offered
        wb = addFieldToShelf(mockWorkbook(), 'sheet1', 'sales', { shelf: 'rows' });
        wb = addFieldToShelf(
            wb,
            'sheet1',
            'order_date',
            { shelf: 'columns' },
            {
                kind: 'continuous',
                date: { mode: 'trunc', level: 'month' },
            },
        );
        const path: DropTarget = { kind: 'encoding', encoding: 'path' };
        expect(canDrop(field('region'), path, sheetOf(wb), wb)).toBe('yes');
    });
});

describe('homeOf', () => {
    it('starts a keyboard drag where the pill sits', () => {
        const sheet = sheetOf(workbook());
        expect(homeOf(pill('p2'), sheet)).toEqual({ targetId: 'shelf:rows', slot: 1 });
        expect(homeOf(pill('p4'), sheet)).toEqual({ targetId: 'encoding:color' });
        expect(homeOf(field('region'), sheet)).toBeUndefined();
    });
});

// Filters added by other code paths keep working with the drop rules
it('removes a filter that was added directly', () => {
    const wb = addFilter(workbook(), 'sheet1', {
        id: 'f7',
        field: 'region',
        stage: 'dimension',
        condition: { kind: 'list', values: [], exclude: true },
    });
    const removed = drop(wb, { kind: 'filter', filterId: 'f7' }, { kind: 'remove' });
    expect(sheetOf(removed).filters).toEqual([]);
});
