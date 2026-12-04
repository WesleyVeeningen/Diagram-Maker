import {
    classifyText,
    guessGeoRole,
    inferField,
    inferFields,
    inferTextType,
    naturalDataType,
    prettyName,
} from './infer.ts';

describe('naturalDataType', () => {
    it('maps DuckDB types to data types', () => {
        expect(naturalDataType('BIGINT')).toBe('integer');
        expect(naturalDataType('UBIGINT')).toBe('integer');
        expect(naturalDataType('HUGEINT')).toBe('integer');
        expect(naturalDataType('DOUBLE')).toBe('float');
        expect(naturalDataType('DECIMAL(18,3)')).toBe('float');
        expect(naturalDataType('BOOLEAN')).toBe('boolean');
        expect(naturalDataType('DATE')).toBe('date');
        expect(naturalDataType('TIMESTAMP')).toBe('datetime');
        expect(naturalDataType('TIMESTAMP WITH TIME ZONE')).toBe('datetime');
        expect(naturalDataType('VARCHAR')).toBe('string');
    });

    it('leaves types we can only show as text undefined', () => {
        expect(naturalDataType('TIME')).toBeUndefined();
        expect(naturalDataType('UUID')).toBeUndefined();
        expect(naturalDataType('VARCHAR[]')).toBeUndefined();
        expect(naturalDataType('STRUCT(a INTEGER)')).toBeUndefined();
    });
});

describe('classifyText', () => {
    it('reads numbers, booleans and blanks', () => {
        expect(classifyText('42')).toBe('integer');
        expect(classifyText('-7')).toBe('integer');
        expect(classifyText('0')).toBe('integer');
        expect(classifyText('3.14')).toBe('float');
        expect(classifyText('.5')).toBe('float');
        expect(classifyText('1e6')).toBe('float');
        expect(classifyText('TRUE')).toBe('boolean');
        expect(classifyText('false')).toBe('boolean');
        expect(classifyText('   ')).toBe('null');
    });

    it('keeps codes with leading zeros and huge numbers as text', () => {
        expect(classifyText('00123')).toBe('string');
        expect(classifyText('1234567890123456789012')).toBe('string');
        expect(classifyText('123456789012345678')).toBe('integer');
    });

    it('accepts real dates only, including leap days', () => {
        expect(classifyText('2024-02-29')).toBe('date');
        expect(classifyText('2000-02-29')).toBe('date');
        expect(classifyText('2023-02-29')).toBe('string');
        expect(classifyText('1900-02-29')).toBe('string');
        expect(classifyText('2024-13-01')).toBe('string');
        expect(classifyText('2024-04-31')).toBe('string');
    });

    it('reads datetimes with or without seconds', () => {
        expect(classifyText('2024-02-29 13:05')).toBe('datetime');
        expect(classifyText('2024-02-29T13:05:09')).toBe('datetime');
        expect(classifyText('2024-02-29 13:05:09.123')).toBe('datetime');
        expect(classifyText('2024-02-29 24:00')).toBe('string');
    });

    it('treats other date formats as text', () => {
        // TRY_CAST can't read these the same way everywhere, so we don't guess
        expect(classifyText('29/02/2024')).toBe('string');
        expect(classifyText('Feb 29, 2024')).toBe('string');
    });
});

describe('inferTextType', () => {
    it('skips nulls and blanks', () => {
        expect(inferTextType([null, '1', undefined, '', '2'])).toBe('integer');
    });

    it('is text when there are no values at all', () => {
        expect(inferTextType([])).toBe('string');
        expect(inferTextType([null, null])).toBe('string');
    });

    it('widens whole numbers among decimals, and dates among datetimes', () => {
        expect(inferTextType(['1', '2.5'])).toBe('float');
        expect(inferTextType(['2024-01-01', '2024-01-02 10:00'])).toBe('datetime');
    });

    it('lets a type win a mixed column when it covers nearly all values', () => {
        const values = [...Array.from({ length: 19 }, (_, i) => String(i)), 'N/A'];
        expect(inferTextType(values)).toBe('integer');
    });

    it('stays text when the mix is too even', () => {
        expect(inferTextType(['1', '2', 'abc'])).toBe('string');
        expect(inferTextType(['2024-01-01', 'soon'])).toBe('string');
    });
});

describe('prettyName', () => {
    it('turns column names into field names', () => {
        expect(prettyName('order_date')).toBe('Order Date');
        expect(prettyName('customer_id')).toBe('Customer ID');
        expect(prettyName('sales')).toBe('Sales');
        expect(prettyName('Sub-Category')).toBe('Sub-Category');
        expect(prettyName('OrderDate')).toBe('OrderDate');
        expect(prettyName('  spaced__out_ ')).toBe('Spaced Out');
    });

    it('handles unicode', () => {
        expect(prettyName('città')).toBe('Città');
        expect(prettyName('東京')).toBe('東京');
        expect(prettyName('łódź_region')).toBe('Łódź Region');
    });

    it('keeps names that would end up empty', () => {
        expect(prettyName('___')).toBe('___');
    });
});

describe('guessGeoRole', () => {
    it('finds geographic columns by name', () => {
        expect(guessGeoRole('Country', 'string')).toBe('country');
        expect(guessGeoRole('state_province', 'string')).toBe('state');
        expect(guessGeoRole('city', 'string')).toBe('city');
        expect(guessGeoRole('Postal Code', 'integer')).toBe('postcode');
        expect(guessGeoRole('lat', 'float')).toBe('latitude');
        expect(guessGeoRole('LNG', 'float')).toBe('longitude');
    });

    it('needs the right type', () => {
        expect(guessGeoRole('latitude', 'string')).toBeUndefined();
        expect(guessGeoRole('city', 'integer')).toBeUndefined();
        expect(guessGeoRole('region', 'string')).toBeUndefined();
    });
});

describe('inferField', () => {
    it('makes numbers continuous SUM measures', () => {
        expect(inferField({ name: 'sales', sqlType: 'DOUBLE' }, [])).toEqual({
            id: 'sales',
            name: 'Sales',
            source: 'column',
            column: 'sales',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'sum',
        });
    });

    it('keeps ID-like numbers as measures', () => {
        const field = inferField({ name: 'customer_id', sqlType: 'BIGINT' }, []);
        expect(field.role).toBe('measure');
    });

    it('makes text, dates and booleans discrete dimensions', () => {
        const text = inferField({ name: 'region', sqlType: 'VARCHAR' }, ['East']);
        expect(text).toMatchObject({ role: 'dimension', kind: 'discrete' });
        expect(text.defaultAggregation).toBe('countd');

        const date = inferField({ name: 'order_date', sqlType: 'DATE' }, []);
        expect(date).toMatchObject({ dataType: 'date', role: 'dimension', kind: 'discrete' });
        expect(date.defaultAggregation).toBe('max');

        const flag = inferField({ name: 'returned', sqlType: 'BOOLEAN' }, []);
        expect(flag).toMatchObject({ dataType: 'boolean', role: 'dimension', kind: 'discrete' });
    });

    it('reads dates and numbers stored as text', () => {
        const date = inferField({ name: 'day', sqlType: 'VARCHAR' }, ['2024-02-29', null]);
        expect(date).toMatchObject({ dataType: 'date', role: 'dimension' });

        const amount = inferField({ name: 'amount', sqlType: 'VARCHAR' }, ['1.5', '2']);
        expect(amount).toMatchObject({ dataType: 'float', role: 'measure' });
    });

    it('averages latitude and longitude, and keeps numeric postcodes as dimensions', () => {
        const lat = inferField({ name: 'Latitude', sqlType: 'DOUBLE' }, []);
        expect(lat).toMatchObject({ geoRole: 'latitude', role: 'measure' });
        expect(lat.defaultAggregation).toBe('avg');

        const zip = inferField({ name: 'zip', sqlType: 'BIGINT' }, []);
        expect(zip).toMatchObject({ geoRole: 'postcode', role: 'dimension', kind: 'discrete' });
    });

    it('shows types we only have as text as strings', () => {
        const field = inferField({ name: 'tags', sqlType: 'VARCHAR[]' }, []);
        expect(field).toMatchObject({ dataType: 'string', role: 'dimension' });
    });

    it('is a string dimension when the column is all null', () => {
        const field = inferField({ name: 'empty', sqlType: 'VARCHAR' }, [null, null]);
        expect(field).toMatchObject({ dataType: 'string', role: 'dimension' });
    });
});

describe('inferFields', () => {
    it('uses the column names as ids, in column order', () => {
        const fields = inferFields(
            [
                { name: 'region', sqlType: 'VARCHAR' },
                { name: 'sales', sqlType: 'DOUBLE' },
            ],
            [{ region: 'East' }],
        );
        expect(fields.map((f) => f.id)).toEqual(['region', 'sales']);
    });

    it('keeps ids free of the reserved "$" and names unique', () => {
        const fields = inferFields(
            [
                { name: '$amount', sqlType: 'DOUBLE' },
                { name: 'order_id', sqlType: 'VARCHAR' },
                { name: 'Order ID', sqlType: 'VARCHAR' },
            ],
            [],
        );
        expect(fields.map((f) => f.id)).toEqual(['_$amount', 'order_id', 'Order ID']);
        expect(fields.map((f) => f.name)).toEqual(['$amount', 'Order ID', 'Order ID (2)']);
    });

    it('works with unicode column names', () => {
        const fields = inferFields(
            [{ name: 'Stadt_Zürich', sqlType: 'VARCHAR' }],
            [{ Stadt_Zürich: 'Zürich' }],
        );
        expect(fields[0]).toMatchObject({ id: 'Stadt_Zürich', name: 'Stadt Zürich' });
    });
});
