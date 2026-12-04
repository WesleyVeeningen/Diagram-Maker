// The SQL text and the errors, without running anything (duckdb.test.ts runs the SQL)
import { ordersDataSource, type CalcField, type Field } from '../../spec/index.ts';
import { functionCatalog } from '../functions.ts';
import { formulaToSql, MAX_SQL_LENGTH, sqlFunctionNames, type SqlScope } from './index.ts';

const scope: SqlScope = { fields: ordersDataSource.fields, parameters: [], weekStart: 'sunday' };

function sqlOf(formula: string, at: SqlScope = scope) {
    const result = formulaToSql(formula, at);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result.sql;
}

// Each error as "message @ the text it underlines"
function errorsOf(formula: string, at: SqlScope = scope) {
    const result = formulaToSql(formula, at);
    if (result.ok) throw new Error(`${formula} compiled: ${result.sql}`);
    return result.diagnostics.map((d) => `${d.message} @ ${formula.slice(d.from, d.to)}`);
}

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

const withCalcs = (...calcs: Field[]): SqlScope => ({
    ...scope,
    fields: [...ordersDataSource.fields, ...calcs],
});

describe('toSql', () => {
    it('compiles the profit ratio the way architecture.md §7.2 says', () => {
        const result = formulaToSql('SUM([Profit]) / SUM([Sales])', scope);
        expect(result).toEqual({
            ok: true,
            sql: '(SUM("profit") / NULLIF(SUM("sales"), 0))',
            dataType: 'float',
            level: 'aggregate',
        });
    });

    it('reads fields by id and keeps literals typed', () => {
        expect(sqlOf('[Order Date]')).toBe('"order_date"');
        expect(sqlOf('[Orders].[Sales] * 1.5')).toBe('("sales" * CAST(1.5 AS DOUBLE))');
        expect(sqlOf('[Quantity] * 2')).toBe('(CAST("quantity" AS BIGINT) * 2)');
        expect(sqlOf('#2024-01-31#')).toBe("DATE '2024-01-31'");
        expect(sqlOf('#2024-01-31 13:45:00#')).toBe("TIMESTAMP '2024-01-31 13:45:00'");
        expect(sqlOf("'it''s'")).toBe("'it''s'");
        expect(sqlOf('SUM([Quantity])')).toBe('CAST(SUM("quantity") AS BIGINT)');
    });

    it('has SQL for every catalog function but the table calcs', () => {
        const expected = functionCatalog
            .filter((def) => def.category !== 'tableCalc')
            .map((def) => def.name)
            .sort();
        expect([...sqlFunctionNames].sort()).toEqual(expected);
    });

    it('stops at checker errors and keeps their spans', () => {
        expect(errorsOf('[Sales] + SUM([Sales])')).toEqual([
            "Cannot mix aggregate and non-aggregate values in '+'. @ [Sales]",
        ]);
        expect(errorsOf('SUM(')).toHaveLength(1);
    });

    it('leaves table calcs to src/calc/table-calcs', () => {
        expect(errorsOf('RUNNING_SUM(SUM([Sales]))')).toEqual([
            'RUNNING_SUM is a table calculation: it runs on the marks, not in SQL. @ RUNNING_SUM',
        ]);
        expect(errorsOf('SUM([Sales]) / TOTAL(SUM([Sales]))')).toEqual([
            'TOTAL is a table calculation: it runs on the marks, not in SQL. @ TOTAL',
        ]);
    });

    it('compiles LODs to the column src/calc/lod joins in', () => {
        const fixed = sqlOf('{FIXED [Region] : SUM([Sales])}');
        expect(fixed).toMatch(/^"\$lod_[0-9a-f]{16}"$/);
        // The same LOD written differently is the same column
        expect(sqlOf('{ fixed [region]: sum([Sales]) }')).toBe(fixed);
        expect(sqlOf('{FIXED [Region] : AVG([Sales])}')).not.toBe(fixed);
        expect(sqlOf('{INCLUDE [Region] : SUM([Sales])}')).toMatch(/^"\$vlod_[0-9a-f]{16}"$/);
        expect(sqlOf('[Sales] / {FIXED [Region] : SUM([Sales])}')).toBe(
            `("sales" / NULLIF(${fixed}, 0))`,
        );
    });

    it('lets the scope take over any node', () => {
        const at: SqlScope = {
            ...scope,
            translate: (expr) => (expr.kind === 'field' ? '"swapped"' : undefined),
        };
        expect(sqlOf('[Sales] + 1', at)).toBe('("swapped" + 1)');
    });

    it('needs date parts, week starts and formats written as text', () => {
        expect(errorsOf('DATEPART([Region], [Order Date])')).toEqual([
            "The date part must be written as text, like 'month'. @ [Region]",
        ]);
        expect(errorsOf("DATETRUNC('week', [Order Date], 'friday')")).toEqual([
            "The week start must be 'sunday' or 'monday'. @ 'friday'",
        ]);
        expect(errorsOf("DATEPARSE([Region], 'x')")).toEqual([
            "The date format must be written as text, like 'dd.MM.yyyy'. @ [Region]",
        ]);
        expect(errorsOf("DATEPARSE('yyyy-QQ', 'x')")).toEqual([
            "The date format symbol \"QQ\" isn't supported @ 'yyyy-QQ'",
        ]);
    });

    it('checks literal patterns before DuckDB sees them', () => {
        expect(errorsOf("REGEXP_MATCH([Product], '(')")).toEqual([
            '"(" is not a valid pattern. @ \'(\'',
        ]);
        expect(errorsOf("REGEXP_MATCH([Product], '(?=a)')")).toEqual([
            "Lookahead and lookbehind are not supported in patterns. @ '(?=a)'",
        ]);
        expect(errorsOf("REGEXP_EXTRACT([Product], 'a+')")).toEqual([
            "The pattern needs a group in parentheses to extract, like (\\d+). @ 'a+'",
        ]);
        expect(errorsOf("REGEXP_EXTRACT_NTH([Product], '(a)', 2)")).toEqual([
            'The pattern has fewer than 2 groups. @ 2',
        ]);
        expect(errorsOf("REGEXP_EXTRACT_NTH([Product], '(a)', [Quantity])")).toEqual([
            'The group number must be a whole number, like 2. @ [Quantity]',
        ]);
        // A pattern from the data can only fail per row
        expect(sqlOf('REGEXP_MATCH([Product], [Region])')).toBe(
            'try(regexp_matches("product", "region"))',
        );
    });

    it('needs a constant percentile between 0 and 1', () => {
        expect(errorsOf('PERCENTILE([Sales], [Discount])')).toEqual([
            'The percentile must be a constant, like 0.9. @ [Discount]',
        ]);
        expect(errorsOf('PERCENTILE([Sales], 1.5)')).toEqual([
            'The percentile must be between 0 and 1. @ 1.5',
        ]);
    });

    it('inlines calcs, and shows their errors on the reference', () => {
        const at = withCalcs(
            calc('margin', 'Margin', '[Profit] / [Sales]'),
            calc('lod', 'Per Region', '{FIXED [Region] : SUM([Sales])}'),
            calc('broken', 'Broken', 'SUM('),
        );
        expect(sqlOf('[Margin] * 100', at)).toBe('((("profit" / NULLIF("sales", 0))) * 100)');
        expect(sqlOf('[Sales] / [Per Region]', at)).toMatch(
            /^\("sales" \/ NULLIF\(\("\$lod_[0-9a-f]{16}"\), 0\)\)$/,
        );
        expect(errorsOf('[Broken] + 1', at)).toEqual([
            '[Broken] has errors in its formula. @ [Broken]',
        ]);
    });

    it('catches cycles', () => {
        const at = withCalcs(calc('a', 'A', '[B] + 1'), calc('b', 'B', '[A] + 1'));
        expect(errorsOf('[A]', at)[0]).toMatch(/Circular reference/);
    });

    it('refuses formulas whose SQL would explode', () => {
        // Every level doubles the SQL: 2^20 copies of "sales"
        const levels = Array.from({ length: 20 }, (_, i) =>
            calc(`c${i}`, `C${i}`, i === 0 ? '[Sales]' : `[C${i - 1}] + [C${i - 1}]`),
        );
        const result = formulaToSql('[C19]', withCalcs(...levels));
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.diagnostics[0].message).toMatch(/too complex/);
        expect(MAX_SQL_LENGTH).toBeGreaterThan(10_000);
    });

    it('reads other field kinds through the scope', () => {
        const bin: Field = {
            ...ordersDataSource.fields[0],
            dataType: 'float',
            id: 'sales_bin',
            name: 'Sales (bin)',
            source: 'bin',
            of: 'sales',
            size: 100,
        };
        const at = withCalcs(bin);
        expect(errorsOf('[Sales (bin)] + 1', at)).toEqual([
            "[Sales (bin)] can't be used in a calculation yet. @ [Sales (bin)]",
        ]);
        const read: SqlScope = { ...at, readField: () => ({ sql: 'FLOOR(x)' }) };
        expect(sqlOf('[Sales (bin)] + 1', read)).toBe('(FLOOR(x) + 1)');
    });

    it('rejects text that SQL could choke on', () => {
        expect(errorsOf("'a\u0000b'")).toEqual(["Text contains a NUL character @ 'a\u0000b'"]);
    });
});
