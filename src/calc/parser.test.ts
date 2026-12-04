import type { Expr } from './ast.ts';
import { parse } from './parser.ts';
import { toSExpr } from './sexpr.ts';

// Parses and prints, failing loudly on a syntax error
function tree(source: string): string {
    const result = parse(source);
    expect(result.diagnostics).toEqual([]);
    return toSExpr(result.ast!);
}

function ast(source: string): Expr {
    const result = parse(source);
    expect(result.diagnostics).toEqual([]);
    return result.ast!;
}

// The single syntax error, as [message, from, to]
function syntaxError(source: string) {
    const result = parse(source);
    expect(result.ast).toBeUndefined();
    expect(result.diagnostics).toHaveLength(1);
    const [diagnostic] = result.diagnostics;
    expect(diagnostic.severity).toBe('error');
    return [diagnostic.message, diagnostic.from, diagnostic.to];
}

describe('parse: literals and references', () => {
    it.each([
        ['42', '42'],
        ['3.5', '3.5f'],
        ['1e3', '1000f'],
        ["'it''s'", '"it\'s"'],
        ['"East"', '"East"'],
        ['true', 'TRUE'],
        ['FALSE', 'FALSE'],
        ['null', 'NULL'],
        ['#2024-01-31#', '#2024-01-31#'],
        ['#2024-01-31 13:45#', '#2024-01-31T13:45:00#'],
        ['#2024-01-31T13:45:10#', '#2024-01-31T13:45:10#'],
        ['[Sales]', '[Sales]'],
        ['[Order Date]', '[Order Date]'],
        ['Sales', '[Sales]'],
        ['[Orders].[Sales]', '[Orders].[Sales]'],
        ['[Parameters].[Top N]', '[Parameters].[Top N]'],
        ['[parameters].[Top N]', '[Parameters].[Top N]'],
        ['[a]]b]', '[a]b]'],
    ])('%s', (source, expected) => {
        expect(tree(source)).toBe(expected);
    });

    it('marks a date with a time', () => {
        expect(ast('#2024-01-31 08:00:00#')).toMatchObject({ kind: 'date', hasTime: true });
        expect(ast('#2024-01-31#')).toMatchObject({ kind: 'date', hasTime: false });
    });

    it('turns [Parameters].[X] into a parameter node', () => {
        expect(ast('[Parameters].[Min Sale]')).toEqual({
            kind: 'parameter',
            name: 'Min Sale',
            from: 0,
            to: 23,
        });
    });
});

describe('parse: operators and precedence', () => {
    it.each([
        ['1 + 2 * 3', '(+ 1 (* 2 3))'],
        ['(1 + 2) * 3', '(* (+ 1 2) 3)'],
        ['1 - 2 - 3', '(- (- 1 2) 3)'],
        ['8 / 4 / 2', '(/ (/ 8 4) 2)'],
        ['7 % 4 * 2', '(* (% 7 4) 2)'],
        ['2 ^ 3 ^ 2', '(^ (^ 2 3) 2)'],
        ['2 * 3 ^ 2', '(* 2 (^ 3 2))'],
        ['-2 ^ 2', '(^ (- 2) 2)'],
        ['2 ^ -1', '(^ 2 (- 1))'],
        ['- -3', '(- (- 3))'],
        ['-[Sales] * 2', '(* (- [Sales]) 2)'],
        ['1 + 2 > 2', '(> (+ 1 2) 2)'],
        ['[a] = 1 OR [b] = 2 AND [c] = 3', '(OR (= [a] 1) (AND (= [b] 2) (= [c] 3)))'],
        ['[a] OR [b] OR [c]', '(OR (OR [a] [b]) [c])'],
        ['NOT [a] AND [b]', '(AND (NOT [a]) [b])'],
        ['NOT [a] = 1', '(NOT (= [a] 1))'],
        ['NOT NOT [a]', '(NOT (NOT [a]))'],
        ['[a] AND NOT [b]', '(AND [a] (NOT [b]))'],
        ['1 == 1', '(= 1 1)'],
        ['1 != 2', '(<> 1 2)'],
        ['1 <> 2', '(<> 1 2)'],
        ['1 <= 2', '(<= 1 2)'],
        ['1 >= 2', '(>= 1 2)'],
        ['(1 < 2) = TRUE', '(= (< 1 2) TRUE)'],
        ['[Region] IN ("East", "West")', '(IN [Region] "East" "West")'],
        ['[Region] NOT IN ("East")', '(NOT IN [Region] "East")'],
        ['[x] + 1 IN (2, 3) AND [y]', '(AND (IN (+ [x] 1) 2 3) [y])'],
        ['NOT [Region] IN ("East")', '(NOT (IN [Region] "East"))'],
        ["'a' + 'b'", '(+ "a" "b")'],
    ])('%s', (source, expected) => {
        expect(tree(source)).toBe(expected);
    });

    it('ignores comments between tokens', () => {
        expect(tree('SUM([Sales]) // total\n/ /* per */ COUNT([Orders])')).toBe(
            '(/ (SUM [Sales]) (COUNT [Orders]))',
        );
    });

    it('gives binary nodes the span from the left to the right operand', () => {
        expect(ast('  [a] + 10 ')).toMatchObject({ kind: 'binary', from: 2, to: 10 });
        // Parentheses are not part of the inner node
        expect(ast('([a] + 10) * 2')).toMatchObject({
            from: 1,
            to: 14,
            left: { from: 1, to: 9 },
        });
    });
});

describe('parse: functions', () => {
    it.each([
        ['SUM([Sales])', '(SUM [Sales])'],
        ['sum([Sales])', '(SUM [Sales])'],
        ['INDEX()', '(INDEX)'],
        ["IIF([Profit] > 0, 'Profit', 'Loss')", '(IIF (> [Profit] 0) "Profit" "Loss")'],
        ['ROUND(SUM([Profit]) / SUM([Sales]), 2)', '(ROUND (/ (SUM [Profit]) (SUM [Sales])) 2)'],
        ["DATEDIFF('day', [Order Date], [Ship Date])", '(DATEDIFF "day" [Order Date] [Ship Date])'],
        ['UNKNOWN_FN(1)', '(UNKNOWN_FN 1)'],
    ])('%s', (source, expected) => {
        expect(tree(source)).toBe(expected);
    });

    it('records the span of the call and of its name', () => {
        expect(ast(' Left([Product], 3)')).toMatchObject({
            kind: 'call',
            name: 'LEFT',
            nameSpan: { from: 1, to: 5 },
            from: 1,
            to: 19,
        });
    });
});

describe('parse: IF and CASE', () => {
    it.each([
        ['IF [a] THEN 1 END', '(IF [a] 1)'],
        ['IF [a] THEN 1 ELSE 2 END', '(IF [a] 1 ELSE 2)'],
        [
            'if [a] then 1 elseif [b] then 2 elseif [c] then 3 else 4 end',
            '(IF [a] 1 [b] 2 [c] 3 ELSE 4)',
        ],
        // ELSE IF opens a nested IF that needs its own END
        ['IF [a] THEN 1 ELSE IF [b] THEN 2 END END', '(IF [a] 1 ELSE (IF [b] 2))'],
        [
            'CASE [Region] WHEN "East" THEN 1 WHEN "West" THEN 2 ELSE 0 END',
            '(CASE [Region] "East" 1 "West" 2 ELSE 0)',
        ],
        [
            'CASE [Parameters].[Break down by] WHEN "Region" THEN [Region] WHEN "Category" THEN [Category] END',
            '(CASE [Parameters].[Break down by] "Region" [Region] "Category" [Category])',
        ],
        ['IF [a] > 1 AND [b] THEN [c] + 1 END * 2', '(* (IF (AND (> [a] 1) [b]) (+ [c] 1)) 2)'],
    ])('%s', (source, expected) => {
        expect(tree(source)).toBe(expected);
    });

    it('spans IF from IF to END', () => {
        expect(ast('x + IF [a] THEN 1 END')).toMatchObject({
            right: { kind: 'if', from: 4, to: 21 },
        });
    });
});

describe('parse: level of detail', () => {
    it.each([
        ['{FIXED [Region] : SUM([Sales])}', '{FIXED ([Region]) (SUM [Sales])}'],
        [
            '{ fixed [Region], [Category] : SUM([Sales]) }',
            '{FIXED ([Region] [Category]) (SUM [Sales])}',
        ],
        ['{INCLUDE [Category] : SUM([Sales])}', '{INCLUDE ([Category]) (SUM [Sales])}'],
        ['{EXCLUDE [Year] : SUM([Sales])}', '{EXCLUDE ([Year]) (SUM [Sales])}'],
        ['{FIXED : SUM([Sales])}', '{FIXED () (SUM [Sales])}'],
        ['{SUM([Sales])}', '{FIXED () (SUM [Sales])}'],
        [
            '{FIXED YEAR([Order Date]) : MIN([Sales])}',
            '{FIXED ((YEAR [Order Date])) (MIN [Sales])}',
        ],
        [
            '{FIXED [Region] : AVG({INCLUDE [Category] : SUM([Sales])})}',
            '{FIXED ([Region]) (AVG {INCLUDE ([Category]) (SUM [Sales])})}',
        ],
        [
            '[Sales] / {FIXED [Region] : SUM([Sales])}',
            '(/ [Sales] {FIXED ([Region]) (SUM [Sales])})',
        ],
    ])('%s', (source, expected) => {
        expect(tree(source)).toBe(expected);
    });

    it('marks the table-scoped form as implicit', () => {
        expect(ast('{ SUM([Sales]) }')).toMatchObject({
            kind: 'lod',
            type: 'fixed',
            implicit: true,
            from: 0,
            to: 16,
        });
        expect(ast('{FIXED : SUM([Sales])}')).toMatchObject({ implicit: false });
    });
});

describe('parse: errors', () => {
    it.each([
        ['', 'The calculation is empty.', 0, 0],
        ['  // just a comment', 'The calculation is empty.', 0, 19],
        ['1 +', 'Expected an expression, found the end of the calculation.', 3, 3],
        ['1 + * 2', "Expected an expression, found '*'.", 4, 5],
        ['1 2', "Expected an operator or the end of the calculation, found '2'.", 2, 3],
        [
            'SUM([Sales]) [Profit]',
            "Expected an operator or the end of the calculation, found '[Profit]'.",
            13,
            21,
        ],
        ['(1 + 2', 'Expected ) to close (, found the end of the calculation.', 6, 6],
        ['1 + 2)', "Expected an operator or the end of the calculation, found ')'.", 5, 6],
        [
            'SUM([Sales]',
            'Expected , or ) in the arguments of SUM, found the end of the calculation.',
            11,
            11,
        ],
        [
            'SUM([Sales] [Profit])',
            "Expected , or ) in the arguments of SUM, found '[Profit]'.",
            12,
            20,
        ],
        ['MAX(1,)', "Expected an expression, found ')'.", 6, 7],
        ['IF [a] 1 END', "Expected THEN after the IF condition, found '1'.", 7, 8],
        [
            'IF [a] THEN 1',
            'Expected ELSEIF, ELSE or END to close IF, found the end of the calculation.',
            13,
            13,
        ],
        [
            'IF [a] THEN 1 ELSEIF [b] 2 END',
            "Expected THEN after the ELSEIF condition, found '2'.",
            25,
            26,
        ],
        [
            'IF [a] THEN 1 ELSE 2',
            'Expected ELSEIF, ELSE or END to close IF, found the end of the calculation.',
            20,
            20,
        ],
        [
            'IF [a] THEN 1 ELSE IF [b] THEN 2 END',
            'Expected ELSEIF, ELSE or END to close IF, found the end of the calculation.',
            36,
            36,
        ],
        ['IF THEN 1 END', "Expected an expression, found 'THEN'.", 3, 7],
        ['CASE [a] ELSE 1 END', "Expected WHEN after the CASE value, found 'ELSE'.", 9, 13],
        ['CASE [a] WHEN 1 2 END', "Expected THEN after the WHEN value, found '2'.", 16, 17],
        [
            'CASE [a] WHEN 1 THEN 2',
            'Expected WHEN, ELSE or END to close CASE, found the end of the calculation.',
            22,
            22,
        ],
        ['END', "Expected an expression, found 'END'.", 0, 3],
        [
            '{FIXED [Region] SUM([Sales])}',
            "Expected , or : after the FIXED dimensions, found 'SUM'.",
            16,
            19,
        ],
        [
            '{FIXED [Region] : SUM([Sales])',
            'Expected } to close the level of detail expression, found the end of the calculation.',
            30,
            30,
        ],
        [
            '{SUM([Sales]) [x]}',
            "Expected } to close the level of detail expression, found '[x]'.",
            14,
            17,
        ],
        [
            '1 < 2 < 3',
            "Comparisons can't be chained. Join them with AND, like a < b AND b < c.",
            6,
            7,
        ],
        [
            '[a] = 1 = TRUE',
            "Comparisons can't be chained. Join them with AND, like a < b AND b < c.",
            8,
            9,
        ],
        ['[Region] NOT "East"', 'Expected IN after NOT, found \'"East"\'.', 13, 19],
        ['[Region] IN "East"', 'Expected ( after IN, found \'"East"\'.', 12, 18],
        [
            '[Region] IN ("East" "West")',
            'Expected , or ) in the IN list, found \'"West"\'.',
            20,
            26,
        ],
        ['[Orders].Sales', "Expected a [field] after '.', found 'Sales'.", 9, 14],
        [
            '#2024-13-01#',
            'Invalid date #2024-13-01#. Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.',
            0,
            12,
        ],
        [
            '#2023-02-29#',
            'Invalid date #2023-02-29#. Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.',
            0,
            12,
        ],
        [
            '#31/01/2024#',
            'Invalid date #31/01/2024#. Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.',
            0,
            12,
        ],
        [
            '#2024-01-01 25:00#',
            'Invalid date #2024-01-01 25:00#. Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.',
            0,
            18,
        ],
        ["'abc", "Unterminated string. Add a closing '.", 0, 4],
        ['SUM([Sales', 'Unterminated field name. Add a closing ].', 4, 10],
        ['1 $ 2', "Unexpected character '$'.", 2, 3],
    ])('%s', (source, message, from, to) => {
        expect(syntaxError(source)).toEqual([message, from, to]);
    });

    it('accepts a leap day', () => {
        expect(tree('#2024-02-29#')).toBe('#2024-02-29#');
    });
});
