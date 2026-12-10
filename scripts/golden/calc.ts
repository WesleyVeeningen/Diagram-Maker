// fixtures/golden/calc: per formula, the S-expression, data type, level, references,
// diagnostics with positions, and the SQL. A formula that does not parse or check has no
// S-expression or SQL, only the diagnostics.
import { check, functionCatalog, parse, toSExpr } from '../../src/calc/index.ts';
import { checkEnv as sqlCheckEnv, formulaToSql, type SqlScope } from '../../src/calc/sql/index.ts';
import { plain } from './canonical.ts';
import type { Files } from './io.ts';
import { dataSourceEverything, everythingData } from './workbooks.ts';

type WeekStart = 'sunday' | 'monday';

const scope = (weekStart: WeekStart): SqlScope => ({
    fields: dataSourceEverything.fields,
    parameters: everythingData.parameters,
    weekStart,
});

export function runFormula(source: string, weekStart: WeekStart) {
    const parsed = parse(source);
    if (!parsed.ast) {
        return { formula: source, weekStart, ok: false, diagnostics: plain(parsed.diagnostics) };
    }
    const checked = check(parsed.ast, sqlCheckEnv(scope(weekStart)));
    const sql = formulaToSql(source, scope(weekStart));
    return plain({
        formula: source,
        weekStart,
        sexpr: toSExpr(parsed.ast),
        dataType: checked.dataType,
        level: checked.level,
        refs: checked.refs,
        parameters: checked.parameters,
        diagnostics: checked.diagnostics,
        sql: sql.ok ? sql.sql : null,
        sqlDiagnostics: sql.ok ? [] : sql.diagnostics,
    });
}

const groups: Record<string, string[]> = {
    literals: [
        '1',
        '1.5',
        '.5',
        '1e3',
        '1E-3',
        '0',
        '-1',
        '- 1',
        '"text"',
        "'single'",
        '"say ""hi"""',
        '"tab\\tnewline\\n"',
        '"ünïcode — 東京"',
        'TRUE',
        'FALSE',
        'true',
        'NULL',
        '#2024-02-29#',
        '#2024-02-29 13:45:00#',
        '[Sales]',
        '[Orders].[Sales]',
        '[Order Date]',
        '[Sub-Category]',
        '[Parameters].[Top N]',
        '[Parameters].[Minimum sales]',
        '[Parameters].[Anchor date]',
        '[Region]',
        '[Margin]',
        '[Region (group)]',
        '[Sales (bin)]',
        '[Top customers]',
        '[Nope]',
        '[Orders].[Nope]',
        '[Other].[Sales]',
    ],
    operators: [
        '1 + 2 * 3',
        '(1 + 2) * 3',
        '2 ^ 3 ^ 2',
        '-2 ^ 2',
        '10 / 4',
        '10 % 4',
        '1 - 2 - 3',
        '1 / 2 / 4',
        '[Sales] + [Profit]',
        '[Sales] * [Quantity]',
        '[Sales] / 0',
        '[Region] + [City]',
        '[Region] + 1',
        '"a" + "b"',
        '[Sales] = 10',
        '[Sales] == 10',
        '[Sales] != 10',
        '[Sales] <> 10',
        '[Sales] < 10 AND [Sales] > 1',
        '[Sales] < 10 OR [Sales] > 100 AND [Profit] > 0',
        'NOT [Sales] > 10',
        'NOT NOT TRUE',
        'TRUE AND NULL',
        'NULL OR TRUE',
        '[Region] = "East"',
        '[Order Date] > #2024-01-01#',
        '[Order Date] = "2024-01-01"',
        '[Sales] > "x"',
        '1 +',
        '(1 + 2',
        '1 + + 2',
        '* 3',
        '1 2',
        '"unterminated',
        '[unterminated',
        '#bad date#',
        '1 @ 2',
        '',
        '   ',
        '// just a comment',
        '1 + 2 // trailing comment',
        '1 /* block */ + 2',
        '\n1 +\n2\n',
    ],
    logic: [
        'IF [Sales] > 100 THEN "big" ELSE "small" END',
        'IF [Sales] > 100 THEN "big" ELSEIF [Sales] > 10 THEN "mid" ELSE "small" END',
        'IF [Sales] > 100 THEN "big" END',
        'IF [Sales] > 100 THEN "big" ELSE 1 END',
        'IF [Sales] THEN 1 ELSE 2 END',
        'IF [Sales] > 100 THEN "big" ELSE "small"',
        'CASE [Region] WHEN "East" THEN 1 WHEN "West" THEN 2 ELSE 0 END',
        'CASE [Region] WHEN "East" THEN 1 WHEN 2 THEN 2 END',
        'CASE WHEN [Sales] > 1 THEN 1 END',
        'IIF([Sales] > 100, "big", "small")',
        'IIF([Sales] > 100, "big", "small", "unknown")',
        'IIF([Sales] > 100, "big")',
        'IFNULL([Discount], 0)',
        'ZN([Profit])',
        'ISNULL([Ship Date])',
        '[Region] IN ("East", "West")',
        '[Quantity] IN (1, 2, 3)',
        '[Region] IN ()',
        'IF [Region] IN ("East") THEN 1 END',
    ],
    aggregates: [
        'SUM([Sales])',
        'SUM([Sales]) / SUM([Profit])',
        'SUM([Sales] * [Quantity])',
        'SUM(SUM([Sales]))',
        'SUM([Region])',
        'AVG([Sales]) + [Sales]',
        'COUNT([Region])',
        'COUNTD([Customer Name])',
        'MIN([Order Date])',
        'MAX([Region])',
        'ATTR([Region])',
        'MEDIAN([Sales])',
        'STDEV([Sales])',
        'STDEVP([Sales])',
        'VAR([Sales])',
        'VARP([Sales])',
        'PERCENTILE([Sales], 0.9)',
        'CORR([Sales], [Profit])',
        'COVAR([Sales], [Profit])',
        'COVARP([Sales], [Profit])',
        'SUM([Sales]) > 100',
        'IF SUM([Sales]) > 100 THEN "big" ELSE "small" END',
        'SUM([Margin])',
        '[Margin] * 100',
        'AGG([Margin])',
        'SUM([Sales]) - [Parameters].[Minimum sales]',
        'SUM([Sales]) / [Parameters].[Top N]',
        'SUM([Top customers])',
    ],
    lod: [
        '{FIXED [Region] : SUM([Sales])}',
        '{FIXED [Region], [Category] : SUM([Sales])}',
        '{FIXED : SUM([Sales])}',
        '{INCLUDE [Customer Name] : AVG([Sales])}',
        '{EXCLUDE [Region] : SUM([Sales])}',
        '{SUM([Sales])}',
        '{FIXED [Region] : [Sales]}',
        '{FIXED [Nope] : SUM([Sales])}',
        'SUM([Sales]) / {FIXED : SUM([Sales])}',
        '{FIXED [Region] : SUM([Sales])} > 100',
        '{FIXED [Customer Name] : MIN([Order Date])}',
    ],
    'table-calcs': [
        'RUNNING_SUM(SUM([Sales]))',
        'RUNNING_AVG(SUM([Sales]))',
        'WINDOW_SUM(SUM([Sales]), -2, 0)',
        'WINDOW_AVG(SUM([Sales]), FIRST(), LAST())',
        'LOOKUP(SUM([Sales]), -1)',
        'LOOKUP(SUM([Sales]), 1)',
        'INDEX()',
        'SIZE()',
        'FIRST()',
        'LAST()',
        'RANK(SUM([Sales]))',
        'RANK(SUM([Sales]), "asc")',
        'RANK_DENSE(SUM([Sales]))',
        'RANK_PERCENTILE(SUM([Sales]))',
        'TOTAL(SUM([Sales]))',
        'SUM([Sales]) / TOTAL(SUM([Sales]))',
        'PREVIOUS_VALUE(0) + SUM([Sales])',
        'RUNNING_SUM([Sales])',
        'RUNNING_SUM(RUNNING_SUM(SUM([Sales])))',
        'RANK(SUM([Sales]), "sideways")',
    ],
    parameters: [
        '[Parameters].[Top N] * 2',
        '[Parameters].[Minimum sales] + 0.5',
        '[Parameters].[Anchor date]',
        'DATEADD("day", [Parameters].[Top N], [Parameters].[Anchor date])',
        '[Parameters].[Flag] AND TRUE',
        '[Region] = [Parameters].[Region]',
        'IF [Parameters].[Region] = "East" THEN 1 ELSE 0 END',
        '[Parameters].[Region]',
    ],
};

// Dates are where the week start matters, so those run with both
const DATE_FORMULA = /DATE|WEEK|DAY|MONTH|NOW|TODAY|YEAR|QUARTER/i;

export function writeCalc(files: Files) {
    // The whole function catalog, for the Mac app's catalog test: names, categories, docs,
    // examples and every signature
    files.json('golden/calc/catalog.json', functionCatalog);

    const catalog = [...functionCatalog]
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((def) => def.example)
        .filter((example) => example.length > 0);
    const all: Record<string, string[]> = { ...groups, 'function-examples': catalog };

    for (const [group, formulas] of Object.entries(all)) {
        const cases = formulas.flatMap((formula) => {
            const sunday = runFormula(formula, 'sunday');
            if (!DATE_FORMULA.test(formula)) return [sunday];
            return [sunday, runFormula(formula, 'monday')];
        });
        files.json(`golden/calc/${group}.json`, {
            description:
                'Per formula: S-expression, data type, level, references, diagnostics with positions and the SQL. Scope: the fields and parameters of spec/valid/everything-data.dmw.',
            cases,
        });
    }
}
