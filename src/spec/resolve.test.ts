import { ordersDataSource } from './examples/index.ts';
import { dashboardIds, nextId, sheetIds } from './ids.ts';
import {
    canBeContinuous,
    findPill,
    MEASURE_NAMES,
    MEASURE_VALUES,
    resolvePill,
    sheetPills,
} from './resolve.ts';
import { examples } from './examples/index.ts';

const resolve = (pill: Parameters<typeof resolvePill>[0]) => resolvePill(pill, ordersDataSource);

describe('resolvePill', () => {
    it('falls back to the field defaults', () => {
        expect(resolve({ id: 'p', field: 'region' })).toMatchObject({
            dataType: 'string',
            role: 'dimension',
            kind: 'discrete',
            aggregation: undefined,
        });
        expect(resolve({ id: 'p', field: 'sales' })).toMatchObject({
            role: 'measure',
            kind: 'continuous',
            aggregation: 'sum',
        });
        expect(resolve({ id: 'p', field: 'discount' })?.aggregation).toBe('avg');
    });

    it('uses the overrides on the pill', () => {
        expect(
            resolve({ id: 'p', field: 'sales', aggregation: 'max', kind: 'discrete' }),
        ).toMatchObject({
            kind: 'discrete',
            aggregation: 'max',
        });
        // Converted pills get the default kind of their new role
        expect(resolve({ id: 'p', field: 'sales', role: 'dimension' })).toMatchObject({
            role: 'dimension',
            kind: 'discrete',
            aggregation: undefined,
        });
        expect(
            resolve({ id: 'p', field: 'region', role: 'measure', aggregation: 'countd' }),
        ).toMatchObject({
            role: 'measure',
            kind: 'continuous',
        });
    });

    it('makes date parts discrete and truncations continuous', () => {
        expect(
            resolve({ id: 'p', field: 'order_date', date: { mode: 'part', part: 'month' } })?.kind,
        ).toBe('discrete');
        expect(
            resolve({ id: 'p', field: 'order_date', date: { mode: 'trunc', level: 'month' } })
                ?.kind,
        ).toBe('continuous');
        expect(resolve({ id: 'p', field: 'order_date', date: { mode: 'exact' } })?.kind).toBe(
            'continuous',
        );
    });

    it('knows Measure Names and Measure Values, and returns undefined for unknown fields', () => {
        expect(resolve({ id: 'p', field: MEASURE_NAMES })).toMatchObject({
            role: 'dimension',
            kind: 'discrete',
        });
        expect(resolve({ id: 'p', field: MEASURE_VALUES })).toMatchObject({
            role: 'measure',
            kind: 'continuous',
        });
        expect(resolve({ id: 'p', field: 'nope' })).toBeUndefined();
    });
});

describe('canBeContinuous', () => {
    it('allows numbers and dates, and counted text', () => {
        expect(canBeContinuous('float')).toBe(true);
        expect(canBeContinuous('date')).toBe(true);
        expect(canBeContinuous('string')).toBe(false);
        expect(canBeContinuous('boolean', 'max')).toBe(false);
        expect(canBeContinuous('string', 'countd')).toBe(true);
    });
});

describe('sheetPills and findPill', () => {
    it('lists shelves first, then the Marks cards, with locations', () => {
        const sheet = examples.find((e) => e.id === 'ex13')!.workbook.sheets[0];
        expect(sheetPills(sheet).map((l) => [l.pill.id, l.location])).toEqual([
            ['p2', { shelf: 'columns', index: 0 }],
            ['p1', { shelf: 'rows', index: 0 }],
            ['p4', { shelf: 'measureValues', index: 0 }],
            ['p5', { shelf: 'measureValues', index: 1 }],
            ['p6', { shelf: 'measureValues', index: 2 }],
            ['p3', { shelf: 'marks', layerId: 'l1', encoding: 'label', index: 0 }],
        ]);
        expect(findPill(sheet, 'p5')?.location).toEqual({ shelf: 'measureValues', index: 1 });
        expect(findPill(sheet, 'nope')).toBeUndefined();
    });
});

describe('ids', () => {
    it('nextId continues after the highest number for the prefix', () => {
        expect(nextId('p', [])).toBe('p1');
        expect(nextId('p', ['p1', 'p4', 'f9', 'px', 'p2'])).toBe('p5');
        expect(nextId('sheet', ['sheet1', 'sheet10'])).toBe('sheet11');
    });

    it('collects the ids inside a sheet and a dashboard', () => {
        const wb = examples.find((e) => e.id === 'dashboard')!.workbook;
        expect(sheetIds(wb.sheets[0])).toEqual([
            'p1',
            'p2',
            'p3',
            'p4',
            'p5',
            'l1',
            'f1',
            'f2',
            'a1',
        ]);
        expect(dashboardIds(wb.dashboards[0])).toEqual([
            'n0',
            'n10',
            'n1',
            'n2',
            'n3',
            'n4',
            'n5',
            'n6',
            'n7',
            'n8',
            'n9',
            'action1',
            'action2',
        ]);
    });
});
