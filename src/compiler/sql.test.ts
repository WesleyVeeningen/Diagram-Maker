import {
    aggregateSql,
    aggregateType,
    aggregationFits,
    datePartSql,
    dateTruncSql,
    literal,
    quoteId,
    SqlError,
} from './sql.ts';

describe('quoteId', () => {
    it('quotes and doubles embedded quotes', () => {
        expect(quoteId('sales')).toBe('"sales"');
        expect(quoteId('my "odd" column')).toBe('"my ""odd"" column"');
    });
});

describe('literal', () => {
    it('writes null, booleans and numbers', () => {
        expect(literal(null)).toBe('NULL');
        expect(literal(true)).toBe('TRUE');
        expect(literal(false)).toBe('FALSE');
        expect(literal(100)).toBe('100');
        expect(literal(-0.25)).toBe('-0.25');
    });

    it('rejects numbers SQL has no literal for', () => {
        expect(() => literal(Number.NaN)).toThrow(SqlError);
        expect(() => literal(Number.POSITIVE_INFINITY)).toThrow(SqlError);
    });

    it("escapes quotes in text, so a value can't end the string", () => {
        expect(literal("O'Brien")).toBe("'O''Brien'");
        expect(literal("x'; DROP TABLE ds_orders; --")).toBe("'x''; DROP TABLE ds_orders; --'");
    });

    it('writes dates and datetimes as typed literals', () => {
        expect(literal('2024-02-29', 'date')).toBe("DATE '2024-02-29'");
        expect(literal('2024-02-29T13:05:00', 'datetime')).toBe("TIMESTAMP '2024-02-29 13:05:00'");
    });

    it('rejects anything that is not an ISO date when a date is expected', () => {
        expect(() => literal("2024-01-01' OR 1=1 --", 'date')).toThrow(SqlError);
        expect(() => literal('yesterday', 'datetime')).toThrow(SqlError);
    });
});

describe('date parts and truncations', () => {
    it('uses DuckDB functions for the plain parts', () => {
        expect(datePartSql('year', '"d"', 'sunday')).toBe('year("d")');
        expect(datePartSql('quarter', '"d"', 'sunday')).toBe('quarter("d")');
        expect(datePartSql('second', '"d"', 'monday')).toBe('second("d")');
    });

    it('counts weekdays from the first day of the week', () => {
        expect(datePartSql('weekday', '"d"', 'sunday')).toBe('(dayofweek("d") + 1)');
        expect(datePartSql('weekday', '"d"', 'monday')).toBe('((isodow("d") - 1) + 1)');
    });

    it('casts truncated dates back to DATE, but not datetimes or hours', () => {
        expect(dateTruncSql('month', '"d"', 'date', 'sunday')).toBe(
            'CAST(date_trunc(\'month\', "d") AS DATE)',
        );
        expect(dateTruncSql('month', '"d"', 'datetime', 'sunday')).toBe(
            'date_trunc(\'month\', "d")',
        );
        expect(dateTruncSql('hour', '"d"', 'date', 'sunday')).toBe('date_trunc(\'hour\', "d")');
    });

    it('shifts DuckDB weeks (Monday) by a day when weeks start on Sunday', () => {
        expect(dateTruncSql('week', '"d"', 'datetime', 'monday')).toBe('date_trunc(\'week\', "d")');
        expect(dateTruncSql('week', '"d"', 'datetime', 'sunday')).toBe(
            '(date_trunc(\'week\', "d" + INTERVAL 1 DAY) - INTERVAL 1 DAY)',
        );
    });
});

describe('aggregates', () => {
    it('maps every aggregation to DuckDB', () => {
        const cases = {
            sum: 'SUM("x")',
            avg: 'AVG("x")',
            median: 'MEDIAN("x")',
            count: 'COUNT("x")',
            countd: 'COUNT(DISTINCT "x")',
            min: 'MIN("x")',
            max: 'MAX("x")',
            attr: 'CASE WHEN MIN("x") IS NOT DISTINCT FROM MAX("x") THEN MIN("x") END',
            stdev: 'STDDEV_SAMP("x")',
            stdevp: 'STDDEV_POP("x")',
            var: 'VAR_SAMP("x")',
            varp: 'VAR_POP("x")',
        } as const;
        for (const [aggregation, sql] of Object.entries(cases)) {
            expect(aggregateSql(aggregation as keyof typeof cases, '"x"', 'float')).toBe(sql);
        }
    });

    it('casts integer sums to BIGINT instead of a HUGEINT', () => {
        expect(aggregateSql('sum', '"q"', 'integer')).toBe('CAST(SUM("q") AS BIGINT)');
    });

    it('knows which aggregations fit a data type', () => {
        expect(aggregationFits('sum', 'float')).toBe(true);
        expect(aggregationFits('median', 'integer')).toBe(true);
        expect(aggregationFits('sum', 'string')).toBe(false);
        expect(aggregationFits('avg', 'date')).toBe(false);
        expect(aggregationFits('countd', 'string')).toBe(true);
        expect(aggregationFits('max', 'date')).toBe(true);
        expect(aggregationFits('attr', 'boolean')).toBe(true);
        expect(aggregationFits('agg', 'float')).toBe(false);
    });

    it('knows the type an aggregate returns', () => {
        expect(aggregateType('count', 'string')).toBe('integer');
        expect(aggregateType('countd', 'date')).toBe('integer');
        expect(aggregateType('avg', 'integer')).toBe('float');
        expect(aggregateType('sum', 'integer')).toBe('integer');
        expect(aggregateType('min', 'date')).toBe('date');
    });
});
