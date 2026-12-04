// The live-mode translator, without a database: what it rewrites, what it refuses and what
// it sends back to an extract.
import { describe, expect, it } from 'vitest';
import { chartExamples } from '../../src/spec/examples/charts.ts';
import { compile } from '../../src/compiler/compile.ts';
import { translate } from '../src/dialect.ts';

const VIEW = 'dsv_orders';

function ok(sql: string): string {
    const result = translate(sql, VIEW);
    if (!result.ok) throw new Error(`${result.code}: ${result.reason}`);
    return result.sql;
}

function refused(sql: string) {
    const result = translate(sql, VIEW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('refused');
}

function unsupported(sql: string) {
    const result = translate(sql, VIEW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported');
}

describe('the supported subset', () => {
    it('turns GROUP BY ALL into the positions of the non-aggregate items', () => {
        expect(
            ok(
                'WITH marks AS (SELECT "region" AS "d0", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL) SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST',
            ),
        ).toBe(
            'WITH marks AS MATERIALIZED (SELECT "region" AS "d0", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY 1) SELECT * FROM marks ORDER BY "d0" ASC NULLS LAST',
        );
    });

    it('groups by () when every item is an aggregate: one group, as in DuckDB', () => {
        expect(ok('SELECT SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL')).toBe(
            'SELECT SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ()',
        );
    });

    it('reads date parts the way DuckDB does, as BIGINT', () => {
        expect(ok('SELECT year("order_date") AS "d0" FROM "dsv_orders"')).toBe(
            'SELECT CAST(EXTRACT(YEAR FROM "order_date") AS BIGINT) AS "d0" FROM "dsv_orders"',
        );
    });

    it('divides as floating point, like DuckDB', () => {
        expect(ok('SELECT FLOOR("quantity" / 5) * 5 AS "d0" FROM "dsv_orders"')).toBe(
            'SELECT FLOOR("quantity" * CAST(1 AS DOUBLE PRECISION) / 5) * 5 AS "d0" FROM "dsv_orders"',
        );
    });

    it('maps cast types to Postgres names', () => {
        expect(
            ok(
                'SELECT CAST("sales" AS DOUBLE) AS "x", CAST("region" AS VARCHAR) AS "y" FROM "dsv_orders"',
            ),
        ).toBe(
            'SELECT CAST("sales" AS DOUBLE PRECISION) AS "x", CAST("region" AS TEXT) AS "y" FROM "dsv_orders"',
        );
    });

    it('translates every chart example the compiler makes today, or says why not', () => {
        const supported: string[] = [];
        for (const example of chartExamples) {
            const workbook = example.workbook;
            const compiled = compile(workbook.sheets[0]!, workbook.dataSources[0]!);
            if (!compiled.ok || !compiled.sql) continue;
            const result = translate(compiled.sql, VIEW);
            if (result.ok) supported.push(example.id);
            else expect(result.code).toBe('unsupported');
        }
        // Bars, text tables, nesting, crosses, months, scatter, small multiples, stacks,
        // filters with a HAVING, heat maps, dual axis, histograms and measure values
        expect(supported).toEqual(chartExamples.map((example) => example.id));
    });
});

describe('refused: never a view query', () => {
    it('refuses a second statement', () => {
        refused('SELECT 1 FROM "dsv_orders"; DELETE FROM orders');
        refused('SELECT 1 FROM "dsv_orders";');
    });

    it('refuses writes, wherever they hide', () => {
        refused('DELETE FROM "dsv_orders"');
        refused('INSERT INTO orders VALUES (1)');
        refused('UPDATE orders SET sales = 0');
        refused('WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone');
        refused('SELECT * INTO copy FROM "dsv_orders"');
        refused('DROP TABLE orders');
        refused('COPY orders TO STDOUT');
        refused('SET statement_timeout = 0');
        refused('BEGIN');
    });

    it('refuses reading any table but the data source', () => {
        refused('SELECT * FROM orders');
        refused('SELECT * FROM "secret_notes"');
        refused('SELECT * FROM public.orders');
        refused('SELECT * FROM "dsv_orders" JOIN "secret_notes" ON true');
        refused(
            'SELECT "region" FROM "dsv_orders" WHERE "region" IN (SELECT note FROM "secret_notes")',
        );
    });

    it('refuses a CTE read before its body ends: Postgres would read the real table', () => {
        refused(
            'WITH a AS (SELECT * FROM "secret_notes"), "secret_notes" AS (SELECT 1) SELECT * FROM a',
        );
        refused(
            'WITH "secret_notes" AS (SELECT * FROM "secret_notes") SELECT * FROM "secret_notes"',
        );
    });

    it('refuses comments and parameters', () => {
        refused('SELECT 1 FROM "dsv_orders" -- hi');
        refused('SELECT 1 FROM "dsv_orders" /* hi */');
        refused('SELECT $1 FROM "dsv_orders"');
        refused('SELECT $$x$$ FROM "dsv_orders"');
    });
});

describe('unsupported: runs on an extract instead', () => {
    it('sends DuckDB-only functions and syntax back', () => {
        unsupported('SELECT median("sales") FROM "dsv_orders"');
        unsupported('SELECT "sales"::INTEGER FROM "dsv_orders"');
        unsupported('SELECT (dayofyear("order_date") - 1) // 7 FROM "dsv_orders"');
        unsupported('SELECT * FROM "dsv_orders" QUALIFY 1 = 1');
        unsupported(`SELECT date_trunc('week', "order_date" + INTERVAL 1 DAY) FROM "dsv_orders"`);
    });

    it('sends Postgres functions back too, so they never run', () => {
        unsupported('SELECT pg_sleep(10) FROM "dsv_orders"');
        unsupported('SELECT pg_read_file(\'/etc/passwd\') FROM "dsv_orders"');
        unsupported('SELECT "pg_sleep"(1) FROM "dsv_orders"');
        unsupported('SELECT pg_catalog.pg_sleep(1) FROM "dsv_orders"');
        unsupported('SELECT current_user FROM "dsv_orders"');
    });

    it("won't let a name stand in for TABLE or VALUES", () => {
        unsupported('WITH x AS (TABLE secret_notes) SELECT * FROM x');
        unsupported('SELECT 1 AS "a" FROM "dsv_orders" UNION SELECT * FROM (VALUES (1)) v');
        unsupported('SELECT 1 AS table FROM "dsv_orders"');
    });

    it('rejects comma joins, even to a quoted name', () => {
        unsupported('SELECT * FROM "dsv_orders", "secret_notes"');
        unsupported(
            'SELECT * FROM "dsv_orders" a LEFT JOIN "dsv_orders" b ON true, "secret_notes"',
        );
    });
});

// Each of these got past an earlier version of the guard (security audit of #32)
describe('the relation guard', () => {
    it('only lets a subquery follow FROM ( and JOIN (', () => {
        unsupported('SELECT s.* FROM ("secret_notes" AS s JOIN "dsv_orders" AS d ON true)');
        unsupported(
            'SELECT 1 FROM "dsv_orders" AS a JOIN ("secret_notes" AS s JOIN "dsv_orders" AS x ON true) ON true',
        );
        unsupported(
            'SELECT COUNT(*) FROM "dsv_orders" WHERE EXISTS (SELECT 1 FROM ("secret_notes" AS s JOIN "dsv_orders" AS x ON true))',
        );
        // Fenced with OFFSET 0, so Postgres plans it as its own level
        expect(ok('SELECT q."n" FROM (SELECT 1 AS "n" FROM "dsv_orders") AS q')).toBe(
            'SELECT q."n" FROM (SELECT 1 AS "n" FROM "dsv_orders" OFFSET 0) AS q',
        );
        expect(ok('SELECT q."n" FROM (SELECT 1 AS "n" FROM "dsv_orders" LIMIT 5) AS q')).toBe(
            'SELECT q."n" FROM (SELECT 1 AS "n" FROM "dsv_orders" LIMIT 5) AS q',
        );
    });

    it('reads the name after a "." as a column, never a keyword', () => {
        // b.limit used to end the FROM clause, so the comma join after it went unchecked
        unsupported(
            'SELECT 1 FROM "dsv_orders" AS a JOIN (SELECT 1 AS "limit" FROM "dsv_orders") AS b ON b.limit = 1, "secret_notes" AS s',
        );
        unsupported(
            'SELECT 1 FROM "dsv_orders" AS a JOIN "dsv_orders" AS b ON a.where IS NULL, "secret_notes" AS s',
        );
    });

    it('only qualifies by a CTE or a FROM alias, never by a column alias or a schema', () => {
        unsupported('SELECT 1 AS "pg_catalog", pg_catalog.pg_authid FROM "dsv_orders"');
        unsupported('SELECT "pg_catalog"."pg_sleep" FROM "dsv_orders"');
        unsupported('SELECT secret_notes.note AS secret_notes FROM "dsv_orders"');
    });

    it('reports every qualified column, for the function check on the server', () => {
        const result = translate(
            'WITH k AS (SELECT "region" AS "$k0" FROM "dsv_orders") SELECT a."row_to_json", k."$k0" FROM "dsv_orders" AS a LEFT JOIN k ON a."region" IS NOT DISTINCT FROM k."$k0"',
            VIEW,
        );
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.fields.sort()).toEqual(['$k0', 'region', 'row_to_json']);
    });

    it('allows no typed literals but DATE and TIMESTAMP', () => {
        unsupported(`SELECT "regclass" 'secret_notes' FROM "dsv_orders"`);
        unsupported(`SELECT 1 AS regrole, regrole 'dm_reader' FROM "dsv_orders"`);
        unsupported(`SELECT a."regclass" 'x' FROM "dsv_orders" AS a`);
        unsupported(`SELECT INTERVAL '1 day' FROM "dsv_orders"`);
        unsupported(`SELECT is 'pg_class' FROM "dsv_orders"`);
        unsupported(`SELECT first 'x' FROM "dsv_orders"`);
        expect(ok(`SELECT 1 FROM "dsv_orders" WHERE "d" >= DATE '2024-01-01'`)).toBe(
            `SELECT 1 FROM "dsv_orders" WHERE "d" >= DATE '2024-01-01'`,
        );
    });

    it('never takes a Postgres keyword for a name, even one declared with AS', () => {
        unsupported('SELECT system_user AS system_user FROM "dsv_orders"');
        unsupported('SELECT 1 AS session_user, session_user FROM "dsv_orders"');
        unsupported(
            `SELECT 1 AS at, 2 AS time, 3 AS zone, "x" AT TIME ZONE 'UTC' FROM "dsv_orders"`,
        );
    });

    it('treats LEFT and BY as keywords only, never as function calls', () => {
        unsupported(`SELECT left('abcdef', 2) FROM "dsv_orders"`);
        unsupported(`SELECT by('x') FROM "dsv_orders"`);
        expect(ok('SELECT "r" FROM "dsv_orders" ORDER BY ("r")')).toBe(
            'SELECT "r" FROM "dsv_orders" ORDER BY ("r")',
        );
    });

    // The GROUP BY ALL rewrite runs after the checks; it used to drop the clause and splice
    // whatever followed into the FROM clause (second audit)
    it('accepts GROUP BY ALL only at the end of its clause', () => {
        unsupported('SELECT MIN("note") AS n FROM "dsv_orders" GROUP BY ALL, "secret_notes"');
        unsupported('SELECT MIN("x") AS n FROM "dsv_orders" GROUP BY ALL, "pg_roles"');
        unsupported(
            `WITH "query_to_xml" AS (SELECT 1 AS "x" FROM "dsv_orders") SELECT MIN(CAST("query_to_xml" AS VARCHAR)) AS f FROM "query_to_xml" GROUP BY ALL ('select 1', true, false, '')`,
        );
        unsupported('SELECT 1 FROM "dsv_orders" WHERE "pg_sleep" GROUP BY ALL (2) IS NULL');
        unsupported(`SELECT "regclass" GROUP BY ALL 'public.secret_notes' FROM "dsv_orders"`);
        unsupported('SELECT a.group BY ALL "row_to_json" FROM "dsv_orders" AS a');
        expect(
            ok('SELECT "r", SUM("s") AS m FROM "dsv_orders" GROUP BY ALL HAVING SUM("s") > 1'),
        ).toBe('SELECT "r", SUM("s") AS m FROM "dsv_orders" GROUP BY 1 HAVING SUM("s") > 1');
    });

    it('never sends text joined with ||, which can build a value too big to read', () => {
        unsupported(`SELECT 'x' || 'y' FROM "dsv_orders"`);
    });

    it('turns odd input into an answer, not an exception', () => {
        // A column named cast, at the very end
        expect(ok('SELECT 1 FROM "dsv_orders" AS a ORDER BY a.cast')).toBe(
            'SELECT 1 FROM "dsv_orders" AS a ORDER BY a.cast',
        );
        unsupported(`SELECT ${'year('.repeat(200)}"d"${')'.repeat(200)} FROM "dsv_orders"`);
    });
});
