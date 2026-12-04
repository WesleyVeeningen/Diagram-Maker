// Where each LOD lands in the CTE chain, and what the compiler says when a sheet uses one
// where the order of operations can't have it. recon.test.ts and orders.test.ts run them.
import { compile } from '../../compiler/compile.ts';
import type { Filter, Sheet } from '../../spec/index.ts';
import {
    calc,
    compileSheet,
    dim,
    listFilter,
    measure,
    salesSource,
    sheetOn,
    withCalcs,
} from './testing.ts';

const source = withCalcs(
    salesSource,
    calc('fixed', 'Region Total', '{FIXED [Region] : SUM([Sales])}'),
    calc('fixed_again', 'Region Share', '[Sales] / {FIXED [Region] : SUM([Sales])}'),
    calc('grand', 'Grand Total', '{SUM([Sales])}'),
    calc('include', 'Per Category', '{INCLUDE [Category] : SUM([Sales])}'),
    calc('avg_include', 'Avg Per Category', 'AVG({INCLUDE [Category] : SUM([Sales])})', {
        defaultAggregation: 'agg',
    }),
);

function sqlOf(parts: Partial<Sheet>) {
    return compileSheet(sheetOn(source, parts), source).sql;
}

function errorsOf(parts: Partial<Sheet>, sheetSource = source) {
    const result = compile(sheetOn(sheetSource, parts), sheetSource);
    return result.diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error')
        .map((diagnostic) => `${diagnostic.path.join('.')}: ${diagnostic.message}`);
}

// The CTE names in a query, in order
const ctes = (sql: string) => [...sql.matchAll(/^(\w+) AS \($/gm)].map((match) => match[1]);

describe('FIXED (step 4)', () => {
    it('is a CTE over ctx, joined into the rows stage null-safely', () => {
        const sql = sqlOf({
            rows: [dim('p1', 'category')],
            columns: [measure('p2', 'fixed', 'sum')],
            filters: [listFilter('f1', 'year', 'context', ['2024'])],
        });
        const [fixedCte] = ctes(sql).filter((name) => name.startsWith('lod_'));
        expect(ctes(sql)).toEqual(['ctx', fixedCte, 'rows', 'marks']);
        expect(sql).toMatch(
            new RegExp(
                `${fixedCte} AS \\(\\n {4}SELECT "region" AS "\\$lod_\\w+\\$0", SUM\\("sales"\\) AS "\\$lod_\\w+"\\n {4}FROM ctx\\n {4}GROUP BY ALL`,
            ),
        );
        expect(sql).toContain(
            `LEFT JOIN ${fixedCte} ON "region" IS NOT DISTINCT FROM ${fixedCte}.`,
        );
    });

    it('is computed once, however many calcs read it', () => {
        const sql = sqlOf({
            rows: [dim('p1', 'category')],
            columns: [measure('p2', 'fixed', 'sum'), measure('p3', 'fixed_again', 'sum')],
        });
        expect(ctes(sql).filter((name) => name.startsWith('lod_'))).toHaveLength(1);
    });

    it('without dims is one row, cross joined', () => {
        const sql = sqlOf({
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'grand', 'min')],
        });
        expect(sql).toMatch(/SELECT SUM\("sales"\) AS "\$lod_\w+"\n {4}FROM "dsv_sales"\n\)/);
        expect(sql).toMatch(/CROSS JOIN lod_\w+/);
    });
});

describe('INCLUDE and EXCLUDE (step 6)', () => {
    it('are CTEs over dimf, looked up per mark by the view dims', () => {
        const sql = sqlOf({
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'avg_include', 'agg')],
            filters: [listFilter('f1', 'category', 'dimension', ['Tech'])],
        });
        expect(ctes(sql)).toEqual(['dimf', 'lod_include_1', 'lod_agg_2', 'lod_mark_3', 'marks']);
        expect(sql).toContain(
            'lod_include_1 AS (\n    SELECT "region" AS "$k0", "category" AS "$k1", SUM("sales") AS "$value"\n    FROM dimf',
        );
        expect(sql).toContain(
            '(SELECT lod_mark_3."$value" FROM lod_mark_3 WHERE lod_mark_3."$k0" IS NOT DISTINCT FROM "region") AS "m0"',
        );
    });
});

describe('where the order of operations rules an LOD out', () => {
    const view = { rows: [dim('p1', 'region')], columns: [measure('p2', 'sales', 'sum')] };
    const range: Filter['condition'] = { kind: 'range', min: 0, includeNull: false };

    it('context and data source filters run before FIXED', () => {
        expect(
            errorsOf({
                ...view,
                filters: [{ id: 'f1', field: 'fixed', stage: 'context', condition: range }],
            }),
        ).toEqual([
            "filters.0: FIXED level of detail expressions run after context and data source filters, so a context filter can't use one",
        ]);
        const filtered = {
            ...source,
            dataSourceFilters: [{ id: 'f1', field: 'fixed_again', condition: range }],
        };
        expect(errorsOf(view, filtered)).toContainEqual(
            'dataSource.dataSourceFilters.0: FIXED level of detail expressions run after context and data source filters',
        );
    });

    it('dimension filters run before INCLUDE and EXCLUDE', () => {
        const filters: Filter[] = [
            { id: 'f1', field: 'include', stage: 'dimension', condition: range },
        ];
        expect(errorsOf({ ...view, filters })).toEqual([
            "filters.0: INCLUDE and EXCLUDE run after dimension filters, so a dimension filter can't use one",
        ]);
    });

    it('Top N and condition filters are step 4 CTEs over ctx', () => {
        const filters: Filter[] = [
            {
                id: 'f1',
                field: 'region',
                stage: 'dimension',
                condition: {
                    kind: 'topN',
                    direction: 'top',
                    n: 1,
                    by: 'fixed',
                    aggregation: 'sum',
                },
            },
        ];
        expect(errorsOf({ ...view, filters })).toEqual([
            "filters.0: Top N and condition filters can't use level of detail expressions yet",
        ]);
    });

    it('a dimension filter on a FIXED result is fine', () => {
        const filters: Filter[] = [
            { id: 'f1', field: 'fixed', stage: 'dimension', condition: range },
        ];
        expect(errorsOf({ ...view, filters })).toEqual([]);
    });

    it('measure filters and sorts on INCLUDE or EXCLUDE results', () => {
        const filters: Filter[] = [
            { id: 'f1', field: 'include', stage: 'measure', aggregation: 'sum', condition: range },
        ];
        expect(errorsOf({ ...view, filters })).toContain(
            "filters.0: Filters on INCLUDE or EXCLUDE results aren't supported yet",
        );
        const sorted = dim('p1', 'region', {
            sort: { by: 'field', field: 'include', aggregation: 'sum', direction: 'asc' },
        });
        expect(errorsOf({ ...view, rows: [sorted] })).toContain(
            "rows.0.sort: Sorting by INCLUDE or EXCLUDE results isn't supported yet",
        );
    });

    it('INCLUDE and EXCLUDE results are measures, aggregated in the view', () => {
        expect(errorsOf({ rows: [dim('p1', 'include', { role: 'dimension' })] })).toEqual([
            'rows.0: "Per Category": INCLUDE and EXCLUDE results are measures. Aggregate it, like SUM.',
        ]);
        const disaggregated = sheetOn(source, {
            rows: [dim('p1', 'region')],
            columns: [dim('p2', 'include')],
        });
        disaggregated.options = { ...disaggregated.options, aggregateMeasures: false };
        const result = compile(disaggregated, source);
        expect(result.diagnostics.map((d) => `${d.path.join('.')}: ${d.message}`)).toEqual([
            'columns.0: "Per Category": INCLUDE and EXCLUDE need aggregated measures (Analysis → Aggregate).',
        ]);
    });
});

it('text that looks like an LOD column is just text', () => {
    const lookalike = withCalcs(
        source,
        calc('text', 'Text', `IF [Category] = '"$lod_0000000000000000"' THEN 1 ELSE 0 END`, {
            dataType: 'integer',
            role: 'dimension',
            kind: 'discrete',
        }),
    );
    expect(
        errorsOf(
            { rows: [dim('p1', 'text')], columns: [measure('p2', 'fixed', 'min')] },
            lookalike,
        ),
    ).toEqual([]);
});
