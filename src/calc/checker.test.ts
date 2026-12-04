import { ordersDataSource, type CalcField, type Parameter } from '../spec/index.ts';
import { checkFormula, type CheckEnv } from './checker.ts';
import { parse } from './parser.ts';
import { check } from './checker.ts';

function calc(id: string, name: string, formula: string): CalcField {
    return {
        id,
        name,
        source: 'calc',
        formula,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'sum',
    };
}

function parameter(id: string, name: string, dataType: Parameter['dataType']): Parameter {
    return { id, name, dataType, value: null, allowed: { kind: 'all' } };
}

const env: CheckEnv = {
    dataSourceName: 'Orders',
    fields: [
        ...ordersDataSource.fields,
        calc('profit_ratio', 'Profit Ratio', 'SUM([Profit]) / SUM([Sales])'),
        calc('region_total', 'Region Total', '{FIXED [Region] : SUM([Sales])}'),
        calc('big_sale', 'Big Sale', '[Sales] >= 200'),
        calc('running', 'Running Sales', 'RUNNING_SUM(SUM([Sales]))'),
        calc('avg_cat', 'Avg Category', '{INCLUDE [Category] : SUM([Sales])}'),
        calc('broken', 'Broken', 'SUM([Sales]'),
        calc('bad_mix', 'Bad Mix', '[Sales] + SUM([Sales])'),
        calc('loop_a', 'Loop A', '[Loop B] + 1'),
        calc('loop_b', 'Loop B', '[Loop A] * 2'),
        calc('self', 'Self', '[Self] + 1'),
        calc('uses_ratio', 'Uses Ratio', '[Profit Ratio] * 100'),
    ],
    parameters: [
        parameter('p_top', 'Top N', 'integer'),
        parameter('p_min', 'Min Sale', 'integer'),
        parameter('p_dim', 'Break down by', 'string'),
        parameter('p_date', 'Start Date', 'date'),
    ],
};

// [dataType, level] of a formula that must check without errors
function typeOf(source: string) {
    const result = checkFormula(source, env);
    expect(result.diagnostics).toEqual([]);
    return [result.dataType, result.level];
}

// Every diagnostic as [message, from, to]
function errors(source: string, checkEnv = env) {
    return checkFormula(source, checkEnv).diagnostics.map((d) => [d.message, d.from, d.to]);
}

// The span of the nth occurrence of a snippet in the source
function at(source: string, snippet: string, occurrence = 1): [number, number] {
    let from = -1;
    for (let i = 0; i < occurrence; i++) from = source.indexOf(snippet, from + 1);
    if (from === -1) throw new Error(`"${snippet}" not found in ${source}`);
    return [from, from + snippet.length];
}

describe('check: types and levels', () => {
    it.each([
        // Literals and parameters are constants
        ['42', 'integer', 'constant'],
        ['4.2', 'float', 'constant'],
        ["'East'", 'string', 'constant'],
        ['TRUE', 'boolean', 'constant'],
        ['NULL', 'null', 'constant'],
        ['#2024-01-31#', 'date', 'constant'],
        ['#2024-01-31 10:00#', 'datetime', 'constant'],
        ['[Parameters].[Top N]', 'integer', 'constant'],
        ['[Parameters].[top n] * 2', 'integer', 'constant'],
        ['PI() * 2', 'float', 'constant'],
        ['TODAY()', 'date', 'constant'],
        // Arithmetic
        ['1 + 2', 'integer', 'constant'],
        ['1 + 2.5', 'float', 'constant'],
        ['7 / 2', 'float', 'constant'],
        ['7 % 2', 'integer', 'constant'],
        ['2 ^ 3', 'float', 'constant'],
        ['-[Quantity]', 'integer', 'row'],
        ['[Quantity] + NULL', 'integer', 'row'],
        ["'a' + 'b'", 'string', 'constant'],
        ['[Order Date] + 7', 'date', 'row'],
        ['[Ship Date] - [Order Date]', 'integer', 'row'],
        ['#2024-01-01 12:00# - #2024-01-01#', 'float', 'constant'],
        // Fields
        ['[Sales]', 'float', 'row'],
        ['Sales', 'float', 'row'],
        ['[sales]', 'float', 'row'],
        ['[Orders].[Sales]', 'float', 'row'],
        ['[Region]', 'string', 'row'],
        ['[Order Date]', 'date', 'row'],
        ['[Sales] * [Quantity]', 'float', 'row'],
        // Comparisons and logic
        ['[Sales] >= 200', 'boolean', 'row'],
        ['[Region] = "East" AND [Sales] > 100', 'boolean', 'row'],
        ['NOT [Big Sale]', 'boolean', 'row'],
        ['[Order Date] < #2024-01-01 08:00#', 'boolean', 'row'],
        ['[Region] IN ("East", "West")', 'boolean', 'row'],
        ['[Quantity] NOT IN (1, 2.5)', 'boolean', 'row'],
        ['SUM([Sales]) >= [Parameters].[Min Sale]', 'boolean', 'aggregate'],
        // Row functions
        ['LEFT([Product], 3)', 'string', 'row'],
        ['ROUND([Sales], 2)', 'float', 'row'],
        ['ABS([Quantity])', 'integer', 'row'],
        ["DATEPART('year', [Order Date])", 'integer', 'row'],
        ["DATETRUNC('month', [Order Date])", 'date', 'row'],
        ["DATEADD('day', 1, #2024-01-01 10:00#)", 'datetime', 'constant'],
        ["DATEDIFF('day', [Order Date], [Ship Date])", 'integer', 'row'],
        ['IIF([Profit] > 0, "Profit", "Loss")', 'string', 'row'],
        ['IFNULL([Quantity], 0.5)', 'float', 'row'],
        ['ZN([Profit])', 'float', 'row'],
        ['ISNULL([Ship Date])', 'boolean', 'row'],
        ['STR([Quantity]) + " items"', 'string', 'row'],
        ['INT([Sales])', 'integer', 'row'],
        ['MIN([Sales], 100)', 'float', 'row'],
        ['MAX([Order Date], [Ship Date])', 'date', 'row'],
        // Aggregates
        ['SUM([Sales])', 'float', 'aggregate'],
        ['SUM([Quantity])', 'integer', 'aggregate'],
        ['SUM(1)', 'integer', 'aggregate'],
        ['AVG([Quantity])', 'float', 'aggregate'],
        ['COUNTD([Customer Name])', 'integer', 'aggregate'],
        ['MIN([Order Date])', 'date', 'aggregate'],
        ['ATTR([Region])', 'string', 'aggregate'],
        ['SUM([Profit]) / SUM([Sales])', 'float', 'aggregate'],
        ['SUM([Sales]) / ATTR([Quantity])', 'float', 'aggregate'],
        ['ROUND(SUM([Profit]) / SUM([Sales]), 2)', 'float', 'aggregate'],
        ['PERCENTILE([Sales], 0.9)', 'float', 'aggregate'],
        ['SUM(IF [Region] = "East" THEN [Sales] END)', 'float', 'aggregate'],
        ['SUM([Sales]) * 2 + 1', 'float', 'aggregate'],
        // Table calcs
        ['RUNNING_SUM(SUM([Sales]))', 'float', 'tableCalc'],
        ['INDEX()', 'integer', 'tableCalc'],
        ['WINDOW_AVG(SUM([Sales]), -2, 0)', 'float', 'tableCalc'],
        ['SUM([Sales]) / TOTAL(SUM([Sales]))', 'float', 'tableCalc'],
        ['ZN(SUM([Sales])) - LOOKUP(ZN(SUM([Sales])), -1)', 'float', 'tableCalc'],
        ['RANK(SUM([Sales]))', 'integer', 'tableCalc'],
        ["RANK(SUM([Sales]), 'asc')", 'integer', 'tableCalc'],
        ['RUNNING_SUM(RUNNING_SUM(SUM([Quantity])))', 'integer', 'tableCalc'],
        // IF and CASE
        ['IF [Sales] > 100 THEN "Big" ELSE "Small" END', 'string', 'row'],
        ['IF [Sales] > 100 THEN 1 ELSEIF [Sales] > 50 THEN 2.5 END', 'float', 'row'],
        ['IF [Big Sale] THEN [Sales] ELSE NULL END', 'float', 'row'],
        ['IF SUM([Sales]) > 710 THEN "Big" ELSE "Small" END', 'string', 'aggregate'],
        ['IF NULL THEN 1 END', 'integer', 'constant'],
        [
            'CASE [Parameters].[Break down by] WHEN "Region" THEN [Region] WHEN "Category" THEN [Category] END',
            'string',
            'row',
        ],
        ['CASE [Quantity] WHEN 1 THEN "one" WHEN 2 THEN "two" ELSE "many" END', 'string', 'row'],
        ['CASE ATTR([Region]) WHEN "East" THEN SUM([Sales]) END', 'float', 'aggregate'],
        // Level of detail
        ['{FIXED [Region] : SUM([Sales])}', 'float', 'row'],
        ['{SUM([Sales])}', 'float', 'row'],
        ['{FIXED : COUNTD([Customer Name])}', 'integer', 'row'],
        ['{FIXED [Customer Name] : MIN([Order Date])}', 'date', 'row'],
        ['{FIXED YEAR([Order Date]) : SUM([Sales])}', 'float', 'row'],
        ['[Sales] / {FIXED [Region] : SUM([Sales])}', 'float', 'row'],
        ['SUM([Sales]) / MIN({SUM([Sales])})', 'float', 'aggregate'],
        ['{INCLUDE [Category] : SUM([Sales])}', 'float', 'viewLod'],
        ['AVG({INCLUDE [Category] : SUM([Sales])})', 'float', 'aggregate'],
        ['SUM([Sales]) / SUM({EXCLUDE [Region] : SUM([Sales])})', 'float', 'aggregate'],
        ['{FIXED [Region] : AVG({INCLUDE [Category] : SUM([Sales])})}', 'float', 'row'],
        ['[Sales] - {INCLUDE [Category] : AVG([Sales])}', 'float', 'viewLod'],
        // Calculated fields take the type and level of their own formula
        ['[Profit Ratio]', 'float', 'aggregate'],
        ['[Profit Ratio] > 0.1', 'boolean', 'aggregate'],
        ['[Uses Ratio]', 'float', 'aggregate'],
        ['[Region Total]', 'float', 'row'],
        ['[Sales] / [Region Total]', 'float', 'row'],
        ['SUM([Sales]) / MIN([Region Total])', 'float', 'aggregate'],
        ['[Big Sale]', 'boolean', 'row'],
        ['[Running Sales]', 'float', 'tableCalc'],
        ['[Avg Category]', 'float', 'viewLod'],
    ])('%s', (source, dataType, level) => {
        expect(typeOf(source)).toEqual([dataType, level]);
    });
});

describe('check: aggregate and non-aggregate mixing', () => {
    it.each([
        ['[Sales] > SUM([Sales])', "'>'", '[Sales]'],
        ['SUM([Sales]) / [Quantity]', "'/'", '[Quantity]'],
        ['SUM([Sales]) / [Region Total]', "'/'", '[Region Total]'],
        ['[Sales] + [Profit Ratio]', "'+'", '[Sales]'],
        ['[Big Sale] AND SUM([Sales]) > 0', 'AND', '[Big Sale]'],
        ['IF [Sales] > 100 THEN SUM([Sales]) END', 'IF', '[Sales] > 100'],
        ['IF SUM([Sales]) > 100 THEN [Region] ELSE "x" END', 'IF', '[Region]'],
        ['CASE [Region] WHEN "East" THEN SUM([Sales]) END', 'CASE', '[Region]'],
        ['IIF(SUM([Sales]) > 0, [Region], "none")', 'IIF', '[Region]'],
        ['MAX([Sales], SUM([Sales]))', 'MAX', '[Sales]'],
        ['[Region] IN (ATTR([Region]))', 'IN', '[Region]'],
        ['[Sales] - RUNNING_SUM(SUM([Sales]))', "'-'", '[Sales]'],
        [
            'SUM([Sales]) + {INCLUDE [Category] : SUM([Sales])}',
            "'+'",
            '{INCLUDE [Category] : SUM([Sales])}',
        ],
    ])('%s', (source, where, culprit) => {
        expect(errors(source)).toEqual([
            [`Cannot mix aggregate and non-aggregate values in ${where}.`, ...at(source, culprit)],
        ]);
    });

    it('reports each mix once, not again in the enclosing expression', () => {
        const source = 'IF [Sales] > SUM([Sales]) THEN 1 ELSE 0 END';
        expect(errors(source)).toEqual([
            ["Cannot mix aggregate and non-aggregate values in '>'.", ...at(source, '[Sales]')],
        ]);
    });
});

describe('check: nested aggregation, table calcs and LODs', () => {
    it.each([
        [
            'SUM(AVG([Sales]))',
            "Argument to SUM is already an aggregation and can't be aggregated again.",
            'AVG([Sales])',
        ],
        [
            'COUNT(SUM([Sales]) + 1)',
            "Argument to COUNT is already an aggregation and can't be aggregated again.",
            'SUM([Sales]) + 1',
        ],
        [
            'AVG([Profit Ratio])',
            "Argument to AVG is already an aggregation and can't be aggregated again.",
            '[Profit Ratio]',
        ],
        [
            'SUM(RUNNING_SUM(SUM([Sales])))',
            "Argument to SUM is already an aggregation and can't be aggregated again.",
            'RUNNING_SUM(SUM([Sales]))',
        ],
        [
            'RUNNING_SUM([Sales])',
            'RUNNING_SUM is a table calculation, so its arguments must be aggregated, like SUM([Sales]).',
            '[Sales]',
        ],
        [
            'LOOKUP([Sales], -1)',
            'LOOKUP is a table calculation, so its arguments must be aggregated, like SUM([Sales]).',
            '[Sales]',
        ],
        [
            'WINDOW_SUM({INCLUDE [Category] : SUM([Sales])})',
            'WINDOW_SUM is a table calculation, so its arguments must be aggregated, like SUM([Sales]).',
            '{INCLUDE [Category] : SUM([Sales])}',
        ],
        [
            '{FIXED [Region] : [Sales]}',
            'The body of a level of detail expression must be an aggregation, like SUM([Sales]).',
            '[Sales]',
        ],
        [
            '{[Sales] * 2}',
            'The body of a level of detail expression must be an aggregation, like SUM([Sales]).',
            '[Sales] * 2',
        ],
        [
            '{FIXED : 1}',
            'The body of a level of detail expression must be an aggregation, like SUM([Sales]).',
            '1',
        ],
        [
            '{FIXED SUM([Sales]) : SUM([Profit])}',
            'Dimensions of a level of detail expression must be row-level, not aggregated.',
            'SUM([Sales])',
        ],
        [
            '{INCLUDE [Region], [Profit Ratio] : SUM([Sales])}',
            'Dimensions of a level of detail expression must be row-level, not aggregated.',
            '[Profit Ratio]',
        ],
        [
            '{FIXED [Region] : RUNNING_SUM(SUM([Sales]))}',
            "Table calculations can't be used inside a level of detail expression.",
            'RUNNING_SUM(SUM([Sales]))',
        ],
        [
            '{FIXED INDEX() : SUM([Sales])}',
            "Table calculations can't be used inside a level of detail expression.",
            'INDEX()',
        ],
        [
            '{FIXED [Region] : SUM([Sales]) / [Running Sales]}',
            "Table calculations can't be used inside a level of detail expression.",
            'SUM([Sales]) / [Running Sales]',
        ],
    ])('%s', (source, message, culprit) => {
        expect(errors(source)).toEqual([[message, ...at(source, culprit)]]);
    });
});

describe('check: type errors', () => {
    it.each([
        ["[Sales] + 'x'", "Can't use '+' with float and string values.", "[Sales] + 'x'"],
        ["'a' - 'b'", "Can't use '-' with string and string values.", "'a' - 'b'"],
        ['TRUE * 2', "Can't use '*' with boolean and integer values.", 'TRUE * 2'],
        [
            '[Order Date] + [Ship Date]',
            "Can't use '+' with date and date values.",
            '[Order Date] + [Ship Date]',
        ],
        ['-[Region]', "Can't negate a string value.", '-[Region]'],
        ['NOT [Sales]', 'NOT needs a boolean value, found float.', '[Sales]'],
        ['[Sales] AND TRUE', 'AND needs boolean values, found float.', '[Sales]'],
        ['TRUE OR "yes"', 'OR needs boolean values, found string.', '"yes"'],
        ['[Region] = 1', "Can't compare string and integer values.", '[Region] = 1'],
        ['[Order Date] > 5', "Can't compare date and integer values.", '[Order Date] > 5'],
        ['[Region] IN ("East", 2)', "Can't compare string and integer values.", '2'],
        ['IF [Sales] THEN 1 END', 'The IF condition must be a boolean, found float.', '[Sales]'],
        [
            'IF [Big Sale] THEN 1 ELSEIF "x" THEN 2 END',
            'The ELSEIF condition must be a boolean, found string.',
            '"x"',
        ],
        [
            'IF [Big Sale] THEN "a" ELSE 1 END',
            'All results of IF must have the same type, found string and integer.',
            '1',
        ],
        [
            'IF [Big Sale] THEN 1 ELSEIF TRUE THEN [Order Date] END',
            'All results of IF must have the same type, found integer and date.',
            '[Order Date]',
        ],
        [
            'CASE [Region] WHEN 1 THEN "a" END',
            "Can't compare string and integer values in CASE.",
            '1',
        ],
        [
            'CASE [Region] WHEN "East" THEN 1 WHEN "West" THEN "two" END',
            'All results of CASE must have the same type, found integer and string.',
            '"two"',
        ],
        ['LEFT([Product])', 'LEFT expects 2 arguments, found 1.', 'LEFT([Product])'],
        ['MID("abc")', 'MID expects 2 or 3 arguments, found 1.', 'MID("abc")'],
        ['INDEX(1)', 'INDEX expects no arguments, found 1.', 'INDEX(1)'],
        ['ABS(1, 2)', 'ABS expects 1 argument, found 2.', 'ABS(1, 2)'],
        ['MIN()', 'MIN expects 1 or 2 arguments, found 0.', 'MIN()'],
        ['WINDOW_SUM()', 'WINDOW_SUM expects 1 to 3 arguments, found 0.', 'WINDOW_SUM()'],
        ['LEFT([Product], "3")', 'Argument 2 of LEFT must be a number, found string.', '"3"'],
        ['SUM([Region])', 'Argument 1 of SUM must be a number, found string.', '[Region]'],
        ['UPPER([Sales])', 'Argument 1 of UPPER must be a string, found float.', '[Sales]'],
        ['YEAR([Region])', 'Argument 1 of YEAR must be a date, found string.', '[Region]'],
        ['IIF([Sales], 1, 2)', 'Argument 1 of IIF must be a boolean, found float.', '[Sales]'],
        [
            'IFNULL([Region], 0)',
            'Arguments of IFNULL must have the same type, found string and integer.',
            '0',
        ],
        [
            "IIF([Big Sale], 'a', 1)",
            'Arguments of IIF must have the same type, found string and integer.',
            '1',
        ],
        [
            "DATEPART('yeer', [Order Date])",
            "Unknown date part 'yeer'. Use one of: year, quarter, month, dayofyear, day, weekday, week, hour, minute, second, iso-year, iso-quarter, iso-week, iso-weekday.",
            "'yeer'",
        ],
        ["RANK(SUM([Sales]), 'up')", "Unknown sort order 'up'. Use 'asc' or 'desc'.", "'up'"],
        ['FOO([Sales])', 'Unknown function FOO.', 'FOO'],
        ['[Salez] * 2', 'Unknown field [Salez].', '[Salez]'],
        ['Salez', 'Unknown field [Salez].', 'Salez'],
        ['[Superstore].[Sales]', 'Unknown data source [Superstore].', '[Superstore].[Sales]'],
        [
            '[Parameters].[Max N] + 1',
            'Unknown parameter [Parameters].[Max N].',
            '[Parameters].[Max N]',
        ],
        ['[Broken] + 1', '[Broken] has errors in its formula.', '[Broken]'],
        ['[Bad Mix]', '[Bad Mix] has errors in its formula.', '[Bad Mix]'],
        ['[Loop A]', 'Circular reference: [Loop A] depends on itself.', '[Loop A]'],
        ['[Self] * 2', 'Circular reference: [Self] depends on itself.', '[Self]'],
    ])('%s', (source, message, culprit) => {
        expect(errors(source)).toEqual([[message, ...at(source, culprit)]]);
    });

    it('does not pile follow-up errors on an unknown field', () => {
        const source = 'IF [Nope] > 1 THEN UPPER([Nope]) + 1 ELSE [Sales] END';
        expect(errors(source)).toEqual([
            ['Unknown field [Nope].', ...at(source, '[Nope]')],
            ['Unknown field [Nope].', ...at(source, '[Nope]', 2)],
        ]);
    });

    it('reports independent errors in one formula', () => {
        const source = 'UPPER(1) + LOWER(2)';
        expect(errors(source)).toEqual([
            ['Argument 1 of UPPER must be a string, found integer.', ...at(source, '1')],
            ['Argument 1 of LOWER must be a string, found integer.', ...at(source, '2')],
        ]);
    });

    it('catches a formula that refers to the field being edited', () => {
        const source = '[Region Total] * 2';
        expect(errors(source, { ...env, fieldId: 'region_total' })).toEqual([
            [
                'Circular reference: [Region Total] depends on itself.',
                ...at(source, '[Region Total]'),
            ],
        ]);
    });

    it('returns syntax errors from checkFormula', () => {
        expect(errors('SUM([Sales]')).toEqual([
            ['Expected , or ) in the arguments of SUM, found the end of the calculation.', 11, 11],
        ]);
    });
});

describe('check: result details', () => {
    it('lists the fields and parameters a formula reads, once each', () => {
        const result = checkFormula(
            'IF SUM([Sales]) > [Parameters].[Min Sale] THEN SUM([Sales]) / [Profit Ratio] END',
            env,
        );
        expect(result.diagnostics).toEqual([]);
        expect(result.refs).toEqual(['sales', 'profit_ratio']);
        expect(result.parameters).toEqual(['p_min']);
    });

    it('records the type and level of every node', () => {
        const parsed = parse('[Sales] / {FIXED [Region] : SUM([Sales])}');
        const result = check(parsed.ast!, env);
        const root = parsed.ast!;
        if (root.kind !== 'binary' || root.right.kind !== 'lod') throw new Error('unexpected tree');
        expect(result.info.get(root.left)).toEqual({ dataType: 'float', level: 'row' });
        expect(result.info.get(root.right)).toEqual({ dataType: 'float', level: 'row' });
        expect(result.info.get(root.right.body)).toEqual({ dataType: 'float', level: 'aggregate' });
        expect(result.info.get(root.right.dims[0])).toEqual({ dataType: 'string', level: 'row' });
    });

    it('accepts any qualifier when the env has no data source name', () => {
        const result = checkFormula('[Superstore].[Sales]', { ...env, dataSourceName: undefined });
        expect(result.diagnostics).toEqual([]);
    });

    it('works with an empty env for constant formulas', () => {
        const result = checkFormula("ROUND(7 / 2, 0) + LEN('abc')", { fields: [], parameters: [] });
        expect([result.dataType, result.level, result.diagnostics]).toEqual([
            'float',
            'constant',
            [],
        ]);
    });
});
