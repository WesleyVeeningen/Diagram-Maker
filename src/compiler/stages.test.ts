// The CTE chain: later issues fill stages, and the chain keeps its order and wiring
import { emptyStages, relationBefore, renderSql, type QueryStages } from './stages.ts';
import { normalizeSql } from './testing.ts';

function marksOnly(): QueryStages {
    const stages = emptyStages('dsv_orders');
    stages.marks.select = ['"region" AS "d0"', 'SUM("sales") AS "m0"'];
    stages.orderBy = ['"d0" ASC NULLS LAST'];
    return stages;
}

describe('relationBefore', () => {
    it('reads from the source while every stage is empty', () => {
        const stages = emptyStages('dsv_orders');
        expect(relationBefore(stages, 'dsf')).toBe('"dsv_orders"');
        expect(relationBefore(stages, 'fixed')).toBe('"dsv_orders"');
        expect(relationBefore(stages, 'marks')).toBe('"dsv_orders"');
    });

    it('reads from the closest stage before it that has something in it', () => {
        const stages = emptyStages('dsv_orders');
        stages.contextFilters = ['"segment" = \'Consumer\''];
        stages.dimensionFilters = ['"region" = \'West\''];

        expect(relationBefore(stages, 'ctx')).toBe('"dsv_orders"');
        // Step 4 CTEs read from ctx (architecture.md §6)
        expect(relationBefore(stages, 'fixed')).toBe('ctx');
        expect(relationBefore(stages, 'rows')).toBe('ctx');
        expect(relationBefore(stages, 'dimf')).toBe('ctx');
        // Step 6 CTEs and the marks read from dimf
        expect(relationBefore(stages, 'viewLod')).toBe('dimf');
        expect(relationBefore(stages, 'marks')).toBe('dimf');
    });
});

describe('renderSql', () => {
    it('leaves out empty stages', () => {
        expect(normalizeSql(renderSql(marksOnly()))).toBe(
            normalizeSql(
                'WITH marks AS (SELECT "region" AS "d0", SUM("sales") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL) SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST',
            ),
        );
    });

    it('has no GROUP BY when measures are disaggregated', () => {
        const stages = marksOnly();
        stages.marks.groupBy = false;
        expect(renderSql(stages)).not.toContain('GROUP BY');
    });

    it('chains every stage in order when they are all filled in', () => {
        // What #21, #22 and #24 will add for the architecture.md §6.1 sheet
        const stages = marksOnly();
        stages.dataSourceFilters = ['"sales" > 0'];
        stages.contextFilters = ['"segment" = \'Consumer\''];
        stages.fixed = [
            {
                name: 'lod_fixed_1',
                sql: `SELECT "customer_name", SUM("sales") AS "v" FROM ${relationBefore(stages, 'fixed')} GROUP BY "customer_name"`,
            },
        ];
        stages.rowColumns = ['f1."v" AS "c_customer_sales"'];
        stages.rowJoins = [
            'LEFT JOIN lod_fixed_1 AS f1 ON ctx."customer_name" IS NOT DISTINCT FROM f1."customer_name"',
        ];
        stages.dimensionFilters = [
            "\"category\" IN ('Furniture', 'Technology')",
            '"c_customer_sales" >= 500',
        ];
        stages.marks.having = ['SUM("sales") >= 100'];

        expect(normalizeSql(renderSql(stages))).toBe(
            normalizeSql(`
                WITH
                dsf AS (SELECT * FROM "dsv_orders" WHERE ("sales" > 0)),
                ctx AS (SELECT * FROM dsf WHERE ("segment" = 'Consumer')),
                lod_fixed_1 AS (SELECT "customer_name", SUM("sales") AS "v" FROM ctx GROUP BY "customer_name"),
                rows AS (
                    SELECT ctx.*, f1."v" AS "c_customer_sales"
                    FROM ctx
                    LEFT JOIN lod_fixed_1 AS f1 ON ctx."customer_name" IS NOT DISTINCT FROM f1."customer_name"
                ),
                dimf AS (
                    SELECT * FROM rows
                    WHERE ("category" IN ('Furniture', 'Technology')) AND ("c_customer_sales" >= 500)
                ),
                marks AS (
                    SELECT "region" AS "d0", SUM("sales") AS "m0"
                    FROM dimf
                    GROUP BY ALL
                    HAVING (SUM("sales") >= 100)
                )
                SELECT * FROM marks
                ORDER BY "d0" ASC NULLS LAST
            `),
        );
    });

    it('moves measure filters after an INCLUDE/EXCLUDE join, so they see its values', () => {
        const stages = marksOnly();
        stages.viewLod = [
            {
                name: 'lod_exclude_1',
                sql: `SELECT SUM("sales") AS "v" FROM ${relationBefore(stages, 'viewLod')}`,
            },
        ];
        stages.viewLodColumns = ['x1."v" AS "c_total"'];
        stages.viewLodJoins = ['CROSS JOIN lod_exclude_1 AS x1'];
        stages.marks.having = ['"m0" >= 100'];

        expect(normalizeSql(renderSql(stages))).toBe(
            normalizeSql(`
                WITH
                lod_exclude_1 AS (SELECT SUM("sales") AS "v" FROM "dsv_orders"),
                marks_base AS (SELECT "region" AS "d0", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL),
                marks AS (
                    SELECT marks_base.*, x1."v" AS "c_total"
                    FROM marks_base
                    CROSS JOIN lod_exclude_1 AS x1
                    WHERE ("m0" >= 100)
                )
                SELECT * FROM marks
                ORDER BY "d0" ASC NULLS LAST
            `),
        );
    });
});
