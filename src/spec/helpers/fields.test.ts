import { blankWorkbook, expectValid } from '../testing.ts';
import {
    addCalculatedField,
    addField,
    addHierarchy,
    renameField,
    setDefaultAggregation,
    setFieldRole,
    updateCalculatedField,
} from './fields.ts';
import type { Workbook } from '../workbook.ts';

const fieldOf = (wb: Workbook, id: string) => wb.dataSources[0].fields.find((f) => f.id === id);

describe('addCalculatedField', () => {
    it('adds an aggregate calc as an AGG measure', () => {
        const wb = addCalculatedField(blankWorkbook(), 'orders', {
            name: 'Profit Ratio',
            formula: 'SUM([Profit]) / SUM([Sales])',
            dataType: 'float',
            role: 'measure',
        });
        expect(fieldOf(wb, 'calc1')).toEqual({
            id: 'calc1',
            name: 'Profit Ratio',
            source: 'calc',
            formula: 'SUM([Profit]) / SUM([Sales])',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        });
        expectValid(wb);
    });

    it('adds a row-level dimension calc', () => {
        const wb = addCalculatedField(blankWorkbook(), 'orders', {
            id: 'big_order',
            name: 'Big Order',
            formula: '[Sales] > 500',
            dataType: 'boolean',
            role: 'dimension',
        });
        expect(fieldOf(wb, 'big_order')).toMatchObject({
            kind: 'discrete',
            defaultAggregation: 'count',
        });
        expectValid(wb);
    });

    it('refuses taken names, taken ids and reserved ids', () => {
        const calc = { name: 'Sales', formula: '1', dataType: 'integer', role: 'measure' } as const;
        expect(() => addCalculatedField(blankWorkbook(), 'orders', calc)).toThrow('already exists');
        expect(() =>
            addCalculatedField(blankWorkbook(), 'orders', { ...calc, name: 'X', id: 'sales' }),
        ).toThrow('already exists');
        expect(() =>
            addCalculatedField(blankWorkbook(), 'orders', { ...calc, name: 'X', id: '$x' }),
        ).toThrow('reserved');
        expect(() => addCalculatedField(blankWorkbook(), 'nope', { ...calc, name: 'X' })).toThrow(
            'Unknown data source',
        );
    });
});

describe('updateCalculatedField', () => {
    it('changes the formula and name of a calc only', () => {
        let wb = addCalculatedField(blankWorkbook(), 'orders', {
            name: 'Margin',
            formula: 'SUM([Profit])',
            dataType: 'float',
            role: 'measure',
        });
        wb = updateCalculatedField(wb, 'orders', 'calc1', {
            formula: 'SUM([Profit]) / 2',
            name: 'Half Profit',
        });
        expect(fieldOf(wb, 'calc1')).toMatchObject({
            formula: 'SUM([Profit]) / 2',
            name: 'Half Profit',
        });
        expect(updateCalculatedField(wb, 'orders', 'calc1', { name: 'Half Profit' })).toBe(wb);
        expect(() => updateCalculatedField(wb, 'orders', 'sales', { formula: '1' })).toThrow(
            'not a calculation',
        );
        expect(() => updateCalculatedField(wb, 'orders', 'calc1', { name: 'Sales' })).toThrow(
            'already exists',
        );
    });
});

describe('addField', () => {
    it('adds a group, a bin and a set', () => {
        let wb = addField(blankWorkbook(), 'orders', {
            name: 'Region (group)',
            source: 'group',
            of: 'region',
            groups: [{ label: 'North & East', members: ['North', 'East'] }],
            includeOther: true,
            dataType: 'string',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        wb = addField(wb, 'orders', {
            name: 'Sales (bin)',
            source: 'bin',
            of: 'sales',
            size: 100,
            dataType: 'float',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        wb = addField(wb, 'orders', {
            name: 'Big regions',
            source: 'set',
            of: 'region',
            definition: {
                kind: 'condition',
                condition: {
                    kind: 'compare',
                    by: 'sales',
                    aggregation: 'sum',
                    op: '>',
                    value: 5000,
                },
            },
            dataType: 'boolean',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        expect(wb.dataSources[0].fields.slice(-3).map((f) => f.id)).toEqual([
            'group1',
            'bin1',
            'set1',
        ]);
        expectValid(wb);
    });

    it('refuses a definition on an unknown field', () => {
        expect(() =>
            addField(blankWorkbook(), 'orders', {
                name: 'Bin',
                source: 'bin',
                of: 'nope',
                size: 10,
                dataType: 'float',
                role: 'dimension',
                kind: 'discrete',
                defaultAggregation: 'countd',
            }),
        ).toThrow('Unknown field');
    });
});

describe('renameField', () => {
    it('renames without touching the id', () => {
        const wb = renameField(blankWorkbook(), 'orders', 'sales', 'Revenue');
        expect(fieldOf(wb, 'sales')?.name).toBe('Revenue');
        expect(renameField(wb, 'orders', 'sales', 'Revenue')).toBe(wb);
        expect(() => renameField(wb, 'orders', 'sales', 'Profit')).toThrow('already exists');
        expect(() => renameField(wb, 'orders', 'sales', ' ')).toThrow('empty');
    });
});

describe('setDefaultAggregation', () => {
    it('changes the default, but never away from AGG', () => {
        let wb = setDefaultAggregation(blankWorkbook(), 'orders', 'sales', 'avg');
        expect(fieldOf(wb, 'sales')?.defaultAggregation).toBe('avg');
        wb = addCalculatedField(wb, 'orders', {
            name: 'R',
            formula: 'SUM([Sales])',
            dataType: 'float',
            role: 'measure',
        });
        expect(() => setDefaultAggregation(wb, 'orders', 'calc1', 'sum')).toThrow('AGG');
    });
});

describe('setFieldRole', () => {
    it('converts a measure to a discrete dimension and back', () => {
        let wb = setFieldRole(blankWorkbook(), 'orders', 'quantity', 'dimension');
        expect(fieldOf(wb, 'quantity')).toMatchObject({ role: 'dimension', kind: 'discrete' });
        wb = setFieldRole(wb, 'orders', 'quantity', 'measure');
        expect(fieldOf(wb, 'quantity')).toMatchObject({
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'sum',
        });
    });

    it('counts a text field turned into a measure', () => {
        const wb = setFieldRole(
            setDefaultAggregation(blankWorkbook(), 'orders', 'city', 'max'),
            'orders',
            'city',
            'measure',
        );
        expect(fieldOf(wb, 'city')).toMatchObject({
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'count',
        });
        expectValid(wb);
    });
});

describe('addHierarchy', () => {
    it('adds a hierarchy', () => {
        const wb = addHierarchy(blankWorkbook(), 'orders', {
            name: 'Location',
            levels: ['region', 'state', 'city'],
        });
        expect(wb.dataSources[0].hierarchies).toEqual([
            { id: 'h1', name: 'Location', levels: ['region', 'state', 'city'] },
        ]);
        expectValid(wb);
    });

    it('refuses short hierarchies, unknown fields and fields already in one', () => {
        const wb = addHierarchy(blankWorkbook(), 'orders', {
            name: 'Location',
            levels: ['region', 'state'],
        });
        expect(() => addHierarchy(wb, 'orders', { name: 'X', levels: ['city'] })).toThrow(
            'two levels',
        );
        expect(() => addHierarchy(wb, 'orders', { name: 'X', levels: ['city', 'nope'] })).toThrow(
            'Unknown field',
        );
        expect(() => addHierarchy(wb, 'orders', { name: 'X', levels: ['state', 'city'] })).toThrow(
            'already in',
        );
    });
});
