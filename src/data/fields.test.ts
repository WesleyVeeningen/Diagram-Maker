import { ordersDataSource, SpecError, type DataSource, type Field } from '../spec/index.ts';
import { renameField, setFieldDataType, setFieldHidden, setFieldRole } from './fields.ts';

function field(dataSource: DataSource, id: string): Field {
    return dataSource.fields.find((f) => f.id === id)!;
}

describe('renameField', () => {
    it('changes the name and keeps the id', () => {
        const next = renameField(ordersDataSource, 'sales', 'Revenue');
        expect(field(next, 'sales').name).toBe('Revenue');
        expect(field(ordersDataSource, 'sales').name).toBe('Sales');
    });

    it('trims, and refuses empty or taken names', () => {
        expect(field(renameField(ordersDataSource, 'sales', '  Omzet '), 'sales').name).toBe(
            'Omzet',
        );
        expect(() => renameField(ordersDataSource, 'sales', '  ')).toThrow(SpecError);
        expect(() => renameField(ordersDataSource, 'sales', 'Profit')).toThrow(/already exists/);
    });

    it('returns the same object when nothing changes', () => {
        expect(renameField(ordersDataSource, 'sales', 'Sales')).toBe(ordersDataSource);
    });

    it('throws for an unknown field', () => {
        expect(() => renameField(ordersDataSource, 'nope', 'x')).toThrow(SpecError);
    });
});

describe('setFieldHidden', () => {
    it('hides and shows a field', () => {
        const hidden = setFieldHidden(ordersDataSource, 'order_id', true);
        expect(field(hidden, 'order_id').hidden).toBe(true);
        const shown = setFieldHidden(hidden, 'order_id', false);
        expect('hidden' in field(shown, 'order_id')).toBe(false);
        expect(setFieldHidden(ordersDataSource, 'order_id', false)).toBe(ordersDataSource);
    });
});

describe('setFieldDataType', () => {
    it('turns a measure into a text dimension', () => {
        const next = setFieldDataType(ordersDataSource, 'quantity', 'string');
        expect(field(next, 'quantity')).toMatchObject({
            dataType: 'string',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
    });

    it('keeps a number dimension a dimension', () => {
        const asNumber = setFieldDataType(ordersDataSource, 'order_id', 'integer');
        expect(field(asNumber, 'order_id')).toMatchObject({
            dataType: 'integer',
            role: 'dimension',
        });
    });

    it('keeps the aggregation of a measure that stays a number', () => {
        const next = setFieldDataType(ordersDataSource, 'sales', 'integer');
        expect(field(next, 'sales')).toMatchObject({
            dataType: 'integer',
            role: 'measure',
            defaultAggregation: 'sum',
        });
    });

    it('gives a date measure MAX', () => {
        const next = setFieldDataType(ordersDataSource, 'sales', 'date');
        expect(field(next, 'sales')).toMatchObject({ role: 'measure', defaultAggregation: 'max' });
    });

    it('never turns a boolean into a date', () => {
        const withFlag = setFieldDataType(ordersDataSource, 'segment', 'boolean');
        expect(() => setFieldDataType(withFlag, 'segment', 'date')).toThrow(/boolean/);
    });

    it('drops latitude from a field that is no longer a number', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            fields: [{ ...field(ordersDataSource, 'profit'), geoRole: 'latitude' }],
        };
        const next = setFieldDataType(dataSource, 'profit', 'string');
        expect(field(next, 'profit').geoRole).toBeUndefined();
    });

    it('refuses calculated fields', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            fields: [
                {
                    id: 'ratio',
                    name: 'Ratio',
                    source: 'calc',
                    formula: 'SUM([Profit]) / SUM([Sales])',
                    dataType: 'float',
                    role: 'measure',
                    kind: 'continuous',
                    defaultAggregation: 'agg',
                },
            ],
        };
        expect(() => setFieldDataType(dataSource, 'ratio', 'string')).toThrow(SpecError);
    });
});

describe('setFieldRole', () => {
    it('makes a measure a discrete dimension', () => {
        const next = setFieldRole(ordersDataSource, 'quantity', 'dimension');
        expect(field(next, 'quantity')).toMatchObject({ role: 'dimension', kind: 'discrete' });
    });

    it('counts a text field turned into a measure', () => {
        const next = setFieldRole(ordersDataSource, 'region', 'measure');
        expect(field(next, 'region')).toMatchObject({
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'countd',
        });
    });

    it('sums a number dimension turned back into a measure', () => {
        const dimension = setFieldRole(ordersDataSource, 'quantity', 'dimension');
        const asNumber = setFieldDataType(
            setFieldDataType(dimension, 'quantity', 'string'),
            'quantity',
            'integer',
        );
        const next = setFieldRole(asNumber, 'quantity', 'measure');
        expect(field(next, 'quantity')).toMatchObject({
            role: 'measure',
            defaultAggregation: 'sum',
        });
    });
});
