// @vitest-environment node
// Calc SQL run for real: DuckDB (blocking Node build) on fixtures/orders.csv, one block per
// function category, plus every example in the function catalog that is an equation.
import { openOrders } from '../../compiler/duckdbTesting.ts';
import type { Row } from '../../compiler/types.ts';
import { ordersDataSource, type CalcField, type Parameter, type Scalar } from '../../spec/index.ts';
import { functionCatalog } from '../functions.ts';
import { formulaToSql, type SqlScope } from './index.ts';

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders ORDER BY order_id, product');
});

afterAll(() => db?.close());

const baseScope: SqlScope = {
    fields: ordersDataSource.fields,
    parameters: [],
    weekStart: 'sunday',
};

function sql(formula: string, scope: SqlScope = baseScope): string {
    const result = formulaToSql(formula, scope);
    if (!result.ok) throw new Error(`${formula}: ${JSON.stringify(result.diagnostics)}`);
    return result.sql;
}

// The value of a formula without fields
function value(formula: string, scope?: SqlScope): Scalar {
    return db.run(`SELECT ${sql(formula, scope)} AS v`)[0].v;
}

// A row-level formula for every order line, in the order of `orders`
function perRow(formula: string): Scalar[] {
    return db
        .run(`SELECT ${sql(formula)} AS v FROM dsv_orders ORDER BY order_id, product`)
        .map((row) => row.v);
}

// An aggregate formula per region
function perRegion(formula: string): Record<string, Scalar> {
    const rows = db.run(
        `SELECT region, ${sql(formula)} AS v FROM dsv_orders GROUP BY region ORDER BY region`,
    );
    return Object.fromEntries(rows.map((row) => [String(row.region), row.v]));
}

function byRegion<T>(reduce: (rows: Row[]) => T): Record<string, T> {
    const groups = new Map<string, Row[]>();
    for (const row of orders) {
        const key = String(row.region);
        groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return Object.fromEntries([...groups].sort().map(([key, rows]) => [key, reduce(rows)]));
}

const numbers = (rows: Row[], column: string) =>
    rows.map((row) => row[column]).filter((v): v is number => typeof v === 'number');
const total = (values: number[]) => values.reduce((sum, v) => sum + v, 0);

function expectClose(actual: Record<string, Scalar>, expected: Record<string, number | null>) {
    expect(Object.keys(actual)).toEqual(Object.keys(expected));
    for (const [key, wanted] of Object.entries(expected)) {
        if (wanted === null) expect(actual[key], key).toBeNull();
        else expect(actual[key] as number, key).toBeCloseTo(wanted, 6);
    }
}

describe('the function catalog in DuckDB', () => {
    // Examples whose two sides differ in the last bits of a double
    const inexact = new Set(['COT(PI()/4) = 1']);
    const equations = functionCatalog.filter(
        (def) =>
            def.category !== 'tableCalc' &&
            / = /.test(def.example) &&
            !def.example.includes('[') &&
            !inexact.has(def.example),
    );

    it('has equations to run', () => {
        expect(equations.length).toBeGreaterThan(50);
    });

    for (const def of equations) {
        it(`${def.name}: ${def.example}`, () => {
            expect(value(def.example)).toBe(true);
        });
    }

    it('compiles every non-table-calc function, with fields too', () => {
        for (const def of functionCatalog) {
            if (def.category === 'tableCalc') continue;
            expect(() => sql(def.example), def.example).not.toThrow();
        }
    });
});

describe('operators and NULL', () => {
    it.each([
        ['7 / 2', 3.5],
        ['7 / 0', null],
        ['7.5 / 0', null],
        ['7 % 3', 1],
        ['-7 % 3', -1],
        ['7 % 0', null],
        ['2 ^ 10', 1024],
        ['-2 ^ 2', 4],
        ['NULL + 1', null],
        ['1 - NULL', null],
        ['1 = NULL', null],
        ['NULL = NULL', null],
        ['TRUE AND NULL', null],
        ['FALSE AND NULL', false],
        ['TRUE OR NULL', true],
        ['NOT (1 > 2)', true],
        ["'a' + 'b'", 'ab'],
        ["'a' + NULL", null],
        ['3 IN (1, 2, 3)', true],
        ['3 NOT IN (1, 2)', true],
        ['3 NOT IN (1, NULL)', null],
        // INTEGER * INTEGER would overflow 32 bits in DuckDB
        ['2147483647 * 2', 4294967294],
        ['2147483647 + 1', 2147483648],
        ['1.5 + 1', 2.5],
    ])('%s = %s', (formula, expected) => {
        expect(value(formula)).toEqual(expected);
    });

    it('falls through to ELSE on a NULL condition', () => {
        expect(value('IF NULL THEN 1 ELSE 2 END')).toBe(2);
        expect(value('IF 1 > 2 THEN 1 ELSEIF NULL THEN 2 ELSEIF 3 > 2 THEN 3 END')).toBe(3);
        expect(value('IF 1 > 2 THEN 1 END')).toBeNull();
        expect(value("CASE NULL WHEN NULL THEN 'null' ELSE 'else' END")).toBe('else');
        expect(value("CASE 2 WHEN 1 THEN 'one' WHEN 2 THEN 'two' END")).toBe('two');
    });

    it('does date arithmetic in days', () => {
        expect(value('#2024-01-31# + 1')).toBe('2024-02-01');
        expect(value('1 + #2024-02-28#')).toBe('2024-02-29');
        expect(value('#2024-03-01# - 1')).toBe('2024-02-29');
        expect(value('#2024-03-01# - #2024-02-01#')).toBe(29);
        expect(value('#2024-01-02 12:00:00# - #2024-01-01#')).toBe(1.5);
        expect(value('#2024-01-01 00:00:00# + 0.25')).toBe('2024-01-01T06:00:00');
    });

    it('compares dates with datetimes', () => {
        expect(value('#2024-01-01# = #2024-01-01 00:00:00#')).toBe(true);
        expect(value('#2024-01-01# < #2024-01-01 00:01:00#')).toBe(true);
    });

    it('computes row-level calcs per order line, with NULLs where Tableau has them', () => {
        expect(perRow('[Profit] / [Sales]')).toEqual(
            orders.map((row) =>
                typeof row.profit === 'number' && typeof row.sales === 'number'
                    ? row.profit / row.sales
                    : null,
            ),
        );
        expect(perRow('[Quantity] * 2')).toEqual(orders.map((row) => Number(row.quantity) * 2));
        expect(perRow("[Region] + ' / ' + [City]")).toEqual(
            orders.map((row) => (row.city === null ? null : `${row.region} / ${row.city}`)),
        );
    });
});

describe('number functions', () => {
    it.each([
        ['ABS(-7.5)', 7.5],
        ['CEILING(-2.5)', -2],
        ['FLOOR(-2.5)', -3],
        ['CEILING(7)', 7],
        ['DIV(-7, 2)', -3],
        ['DIV(7.5, 2)', 3],
        ['DIV(7, 0)', null],
        ['ROUND(2.5)', 3],
        ['ROUND(-2.5)', -3],
        ['ROUND(1234, -2)', 1200],
        ['ROUND(3.14159, 2.9)', 3.14],
        ['SIGN(0)', 0],
        ['SQUARE(-3)', 9],
        ['SQUARE(100000)', 10000000000],
        ['LOG(8, 2)', 3],
        ['ZN(NULL)', 0],
        ['ZN(4)', 4],
        // Undefined results are NULL, not a failed query
        ['SQRT(-1)', null],
        ['LN(0)', null],
        ['LOG(-1)', null],
        ['LOG(8, 1)', null],
        ['ACOS(2)', null],
        ['ASIN(-2)', null],
        ['POWER(-8, 1/3)', null],
    ])('%s = %s', (formula, expected) => {
        const actual = value(formula);
        if (typeof expected === 'number') expect(actual as number).toBeCloseTo(expected, 9);
        else expect(actual).toEqual(expected);
    });

    it('returns 0 for NULL profit with ZN', () => {
        expect(perRow('ZN([Profit])')).toEqual(orders.map((row) => row.profit ?? 0));
    });
});

describe('string functions', () => {
    it.each([
        ["FIND('Calculation', 'a', 3)", 7],
        ["FIND('Calculation', 'z')", 0],
        ["FIND('Calculation', 'C', 2)", 0],
        ["FINDNTH('a-b-c', '-', 1)", 2],
        ["FINDNTH('a-b-c', '-', 3)", 0],
        ["FINDNTH('a-b-c', '', 1)", 0],
        ["FINDNTH(NULL, '-', 1)", null],
        ["LEFT('abc', -1)", ''],
        ["RIGHT('abc', 10)", 'abc'],
        ["MID('Furniture', 4)", 'niture'],
        ["MID('Furniture', 0, 3)", 'Fur'],
        ["MID('Furniture', 4, -1)", ''],
        ["SPLIT('a-b-c', '-', -1)", 'c'],
        ["SPLIT('a-b-c', '-', 5)", ''],
        ["PROPER('o''neil of new-york')", "O'Neil Of New-York"],
        ["PROPER('ÉCOLE')", 'École'],
        ['PROPER(NULL)', null],
        ["LEN('東京')", 2],
        ["UPPER('kraków')", 'KRAKÓW'],
        ["REGEXP_EXTRACT('abc', 'x(y)')", null],
        ["REGEXP_EXTRACT_NTH('ab12', '([a-z]+)([0-9]+)', 1)", 'ab'],
        ["REGEXP_REPLACE('a.b.c', '\\.', '-')", 'a-b-c'],
        ["REGEXP_MATCH('Chair', '^ch')", false],
        ['CHAR(55296)', null],
        ['SPACE(-1)', ''],
        ["CONTAINS(NULL, 'a')", null],
    ])('%s = %s', (formula, expected) => {
        expect(value(formula)).toEqual(expected);
    });

    it('reads text with quotes and SQL in it as plain text', () => {
        expect(value("'it''s'")).toBe("it's");
        expect(value('"say ""hi"""')).toBe('say "hi"');
        expect(value("'''); DROP TABLE ds_orders; --'")).toBe("'); DROP TABLE ds_orders; --");
        expect(value("'line\\nbreak'")).toBe('line\\nbreak');
        expect(db.run('SELECT COUNT(*) AS n FROM ds_orders')[0].n).toBe(50);
    });

    it('matches patterns on the data', () => {
        expect(perRow("REGEXP_MATCH([Product], 'Chair')")).toEqual(
            orders.map((row) => String(row.product).includes('Chair')),
        );
    });
});

describe('date functions', () => {
    const sunday = baseScope;
    const monday: SqlScope = { ...baseScope, weekStart: 'monday' };

    it.each([
        ["DATEADD('month', 1, #2024-01-31#)", '2024-02-29'],
        ["DATEADD('quarter', -1, #2024-05-31#)", '2024-02-29'],
        ["DATEADD('week', 2, #2024-01-01#)", '2024-01-15'],
        ["DATEADD('hour', 3, #2024-01-01 22:00:00#)", '2024-01-02T01:00:00'],
        ["DATEADD('day', 1.9, #2024-01-01#)", '2024-01-02'],
        ["DATEDIFF('year', #2023-12-31#, #2024-01-01#)", 1],
        ["DATEDIFF('month', #2024-01-31#, #2024-02-01#)", 1],
        ["DATEDIFF('day', #2024-02-28#, #2024-03-01#)", 2],
        ["DATEDIFF('day', #2024-01-02#, #2024-01-01#)", -1],
        ["DATEDIFF('hour', #2024-01-01 23:59:00#, #2024-01-02 00:01:00#)", 1],
        ["DATEDIFF('day', #2024-01-01#, #2024-01-02 06:00:00#)", 1],
        ["DATENAME('month', #2024-03-01#)", 'March'],
        ["DATENAME('weekday', #2024-05-17#)", 'Friday'],
        ["DATENAME('year', #2024-05-17#)", '2024'],
        ["DATEPARSE('dd.MM.yyyy', '31.01.2024')", '2024-01-31T00:00:00'],
        ["DATEPARSE('yyyy-MM-dd''T''HH:mm', '2024-01-31T13:45')", '2024-01-31T13:45:00'],
        ["DATEPARSE('dd.MM.yyyy', 'not a date')", null],
        ["DATEPART('dayofyear', #2024-12-31#)", 366],
        ["DATETRUNC('quarter', #2024-05-17 13:45:00#)", '2024-04-01T00:00:00'],
        ["DATETRUNC('month', #2024-05-17#)", '2024-05-01'],
        ["DATETRUNC('iso-year', #2024-12-30#)", '2024-12-30'],
        ["DATETRUNC('iso-quarter', #2024-05-17#)", '2024-04-01'],
        ["DATEPART('iso-quarter', #2024-12-30#)", 1],
        ["DATEDIFF('iso-year', #2024-12-29#, #2024-12-30#)", 1],
        ['ISDATE(NULL)', null],
        ['MAKEDATE(2024, 2, 30)', null],
        ['MAKEDATE(2024, 2, 29)', '2024-02-29'],
        ['MAKETIME(13, 45, 30)', '1899-12-30T13:45:30'],
        ['MAKETIME(25, 0, 0)', null],
        ['MAKEDATETIME(#2024-01-31#, #2000-01-01 13:45:00#)', '2024-01-31T13:45:00'],
        ['MAKEDATETIME(#2024-01-31 08:00:00#, #2000-01-01#)', '2024-01-31T00:00:00'],
    ])('%s = %s', (formula, expected) => {
        expect(value(formula)).toEqual(expected);
    });

    it('uses the data source week start, or the one passed in', () => {
        // Saturday 2024-01-06 to Sunday 2024-01-07 crosses a Sunday week boundary only
        const diff = "DATEDIFF('week', #2024-01-06#, #2024-01-07#)";
        expect(value(diff, sunday)).toBe(1);
        expect(value(diff, monday)).toBe(0);
        expect(value("DATEDIFF('week', #2024-01-06#, #2024-01-07#, 'monday')", sunday)).toBe(0);
        expect(value("DATEDIFF('iso-week', #2024-01-06#, #2024-01-08#)", sunday)).toBe(1);

        expect(value("DATETRUNC('week', #2024-05-17#)", sunday)).toBe('2024-05-12');
        expect(value("DATETRUNC('week', #2024-05-17#)", monday)).toBe('2024-05-13');
        expect(value("DATEPART('weekday', #2024-05-17#)", sunday)).toBe(6);
        expect(value("DATEPART('weekday', #2024-05-17#)", monday)).toBe(5);
        // 2024-01-01 is a Monday
        expect(value('WEEK(#2024-01-07#)', sunday)).toBe(2);
        expect(value('WEEK(#2024-01-07#)', monday)).toBe(1);
        expect(value("DATEPART('week', #2024-01-07#, 'monday')", sunday)).toBe(1);
    });

    it('reads the clock in DuckDB, not at compile time', () => {
        expect(sql('NOW()')).toContain('get_current_timestamp()');
        expect(String(value('TODAY()'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(String(value('NOW()'))).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('counts days to ship per line, NULL without a ship date', () => {
        const day = 86_400_000;
        expect(perRow("DATEDIFF('day', [Order Date], [Ship Date])")).toEqual(
            orders.map((row) =>
                row.ship_date === null
                    ? null
                    : (Date.parse(String(row.ship_date)) - Date.parse(String(row.order_date))) /
                      day,
            ),
        );
    });
});

describe('type conversion', () => {
    it.each([
        ['INT(-2.7)', -2],
        ["INT('3.7')", 3],
        ["INT('abc')", null],
        ['INT(TRUE)', 1],
        ['INT(#1900-01-01#)', 2],
        ['INT(#1900-01-01 18:00:00#)', 2],
        ["FLOAT('abc')", null],
        ['FLOAT(#1900-01-01 18:00:00#)', 2.75],
        ['STR(NULL)', null],
        ['STR(#2024-01-31#)', '2024-01-31'],
        ['STR(TRUE)', 'true'],
        ['DATE(2)', '1900-01-01'],
        ["DATE('2024-02-30')", null],
        ['DATE(#2024-01-31 13:45:00#)', '2024-01-31'],
        ['DATETIME(2.75)', '1900-01-01T18:00:00'],
        ['DATETIME(#2024-01-31#)', '2024-01-31T00:00:00'],
    ])('%s = %s', (formula, expected) => {
        expect(value(formula)).toEqual(expected);
    });
});

describe('logical functions', () => {
    it.each([
        ["IIF(1 > 2, 'yes', 'no')", 'no'],
        ["IIF(NULL, 'yes', 'no')", null],
        ["IIF(NULL, 'yes', 'no', 'unknown')", 'unknown'],
        ['IFNULL(NULL, 3)', 3],
        ['ISNULL(NULL)', true],
        ['ISNULL(1)', false],
    ])('%s = %s', (formula, expected) => {
        expect(value(formula)).toEqual(expected);
    });

    it('fills NULL cities per line', () => {
        expect(perRow("IFNULL([City], 'Unknown')")).toEqual(
            orders.map((row) => row.city ?? 'Unknown'),
        );
        expect(perRow('ISNULL([Ship Date])').filter(Boolean)).toHaveLength(1);
    });
});

describe('aggregate functions', () => {
    it('divides after aggregating: SUM([Profit]) / SUM([Sales])', () => {
        expectClose(
            perRegion('SUM([Profit]) / SUM([Sales])'),
            byRegion((rows) => total(numbers(rows, 'profit')) / total(numbers(rows, 'sales'))),
        );
    });

    it('skips NULLs', () => {
        expectClose(
            perRegion('COUNT([Profit])'),
            byRegion((rows) => numbers(rows, 'profit').length),
        );
        expectClose(
            perRegion('AVG([Discount])'),
            byRegion((rows) => total(numbers(rows, 'discount')) / numbers(rows, 'discount').length),
        );
        expect(value('SUM(NULL)')).toBeNull();
        expect(value('COUNT(NULL)')).toBe(0);
    });

    it.each([
        ['MIN([Sales])', (rows: Row[]) => Math.min(...numbers(rows, 'sales'))],
        ['MAX([Sales])', (rows: Row[]) => Math.max(...numbers(rows, 'sales'))],
        ['SUM([Quantity])', (rows: Row[]) => total(numbers(rows, 'quantity'))],
        [
            'COUNTD([Customer Name])',
            (rows: Row[]) => new Set(rows.map((row) => row.customer_name)).size,
        ],
        [
            'MEDIAN([Sales])',
            (rows: Row[]) => {
                const sorted = numbers(rows, 'sales').sort((a, b) => a - b);
                const middle = sorted.length / 2;
                return sorted.length % 2
                    ? sorted[Math.floor(middle)]
                    : (sorted[middle - 1] + sorted[middle]) / 2;
            },
        ],
        [
            'VARP([Sales])',
            (rows: Row[]) => {
                const values = numbers(rows, 'sales');
                const mean = total(values) / values.length;
                return total(values.map((v) => (v - mean) ** 2)) / values.length;
            },
        ],
        [
            'VAR([Sales])',
            (rows: Row[]) => {
                const values = numbers(rows, 'sales');
                const mean = total(values) / values.length;
                return total(values.map((v) => (v - mean) ** 2)) / (values.length - 1);
            },
        ],
    ])('%s per region', (formula, reduce) => {
        expectClose(perRegion(formula), byRegion(reduce));
    });

    it('relates aggregates to each other', () => {
        const median = perRegion('MEDIAN([Sales])');
        expectClose(perRegion('PERCENTILE([Sales], 0.5)'), median as Record<string, number>);
        const ones = byRegion(() => 1);
        expectClose(perRegion('CORR([Sales], [Sales])'), ones);
        expectClose(perRegion('STDEVP([Sales]) ^ 2 / VARP([Sales])'), ones);
        expectClose(perRegion('STDEV([Sales]) ^ 2 / VAR([Sales])'), ones);
        expectClose(perRegion('COVARP([Sales], [Sales]) / VARP([Sales])'), ones);
        expectClose(perRegion('COVAR([Sales], [Sales]) / VAR([Sales])'), ones);
    });

    it('gives ATTR the value only when every row agrees', () => {
        const regions = perRegion('ATTR([Region])');
        for (const [region, attr] of Object.entries(regions)) expect(attr).toBe(region);
        for (const attr of Object.values(perRegion('ATTR([City])'))) expect(attr).toBeNull();
    });

    it('takes the row-level MIN and MAX of two values, NULL when either is', () => {
        expect(value('MIN(3, 2)')).toBe(2);
        expect(value("MAX('a', 'b')")).toBe('b');
        expect(value('MIN(3, NULL)')).toBeNull();
        expect(perRow('MAX([Profit], 0)')).toEqual(
            orders.map((row) => (row.profit === null ? null : Math.max(Number(row.profit), 0))),
        );
    });

    // try() can't hold an aggregate in DuckDB, so these must bind without it
    it('runs functions that guard bad values on aggregates too', () => {
        const regions = byRegion(() => 0);
        const run = (formula: string) => Object.keys(perRegion(formula));
        for (const formula of [
            'SQRT(SUM([Sales]))',
            'LOG(SUM([Sales]), 10)',
            'LN(SUM([Profit]))',
            'ACOS(AVG([Discount]))',
            'COT(SUM([Profit]))',
            'POWER(SUM([Profit]), 0.5)',
            'CHAR(MAX([Quantity]) + 64)',
            'SPACE(MIN([Quantity]))',
            "DATEADD('day', 1, MAX([Order Date]))",
            'MAX([Order Date]) + 1.5',
            'MAKEDATE(YEAR(MAX([Order Date])), 1, 1)',
            'DATE(AVG([Quantity]))',
            'REGEXP_MATCH(MIN([Product]), MIN([Region]))',
        ]) {
            expect(run(formula), formula).toEqual(Object.keys(regions));
        }
        expect(perRegion('SQRT(MIN([Profit]))').West).toBeNull();
    });

    it('averages days to ship (fixtures/expected/avg-days-to-ship-by-region.json)', () => {
        expectClose(perRegion("AVG(DATEDIFF('day', [Order Date], [Ship Date]))"), {
            East: 3.75,
            North: 3.181818181818,
            South: 4.636363636364,
            West: 3.6,
        });
    });
});

describe('calcs, parameters and quoting', () => {
    const calc = (id: string, name: string, formula: string): CalcField => ({
        id,
        name,
        source: 'calc',
        formula,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'sum',
    });

    it('inlines calcs that read other calcs', () => {
        const scope: SqlScope = {
            ...baseScope,
            fields: [
                ...ordersDataSource.fields,
                calc('margin', 'Margin', '[Profit] / [Sales]'),
                calc('big', 'Big Margin', '[Margin] > 0.1'),
                calc('ratio', 'Profit Ratio', 'SUM([Profit]) / SUM([Sales])'),
            ],
        };
        const big = db.run(
            `SELECT ${sql('[Big Margin]', scope)} AS v FROM dsv_orders ORDER BY order_id, product`,
        );
        expect(big.map((row) => row.v)).toEqual(
            orders.map((row) =>
                typeof row.profit === 'number' ? row.profit / Number(row.sales) > 0.1 : null,
            ),
        );
        const scoped = (formula: string) => {
            const rows = db.run(
                `SELECT region, ${sql(formula, scope)} AS v FROM dsv_orders GROUP BY region ORDER BY region`,
            );
            return Object.fromEntries(rows.map((row) => [String(row.region), row.v]));
        };
        expect(scoped('[Profit Ratio] * 100')).toEqual(
            Object.fromEntries(
                Object.entries(perRegion('SUM([Profit]) / SUM([Sales])')).map(([k, v]) => [
                    k,
                    Number(v) * 100,
                ]),
            ),
        );
    });

    it('reads parameters as typed constants', () => {
        const parameter = (
            id: string,
            name: string,
            dataType: Parameter['dataType'],
            current: Scalar,
        ): Parameter => ({ id, name, dataType, value: current, allowed: { kind: 'all' } });
        const scope: SqlScope = {
            ...baseScope,
            parameters: [
                parameter('n', 'Top N', 'integer', 5),
                parameter('label', 'Label', 'string', "it's'); DROP TABLE ds_orders; --"),
                parameter('from', 'From', 'date', '2024-02-29'),
                parameter('none', 'Nothing', 'float', null),
            ],
        };
        expect(value('[Parameters].[Top N] * 2', scope)).toBe(10);
        expect(value('[Parameters].[Label]', scope)).toBe("it's'); DROP TABLE ds_orders; --");
        expect(value('[Parameters].[From] + 1', scope)).toBe('2024-03-01');
        expect(value('ZN([Parameters].[Nothing])', scope)).toBe(0);
        expect(db.run('SELECT COUNT(*) AS n FROM ds_orders')[0].n).toBe(50);
    });

    it('quotes field ids, whatever they contain', () => {
        const odd = {
            ...ordersDataSource.fields[0],
            id: 'a"b; DROP TABLE ds_orders; --',
            name: 'Odd ]] name',
        };
        const scope: SqlScope = { ...baseScope, fields: [odd] };
        const compiled = sql('[Odd ]]]] name]', scope);
        expect(compiled).toBe('"a""b; DROP TABLE ds_orders; --"');
        expect(db.run(`SELECT ${compiled} AS v FROM (SELECT 42 AS ${compiled})`)[0].v).toBe(42);
    });
});
