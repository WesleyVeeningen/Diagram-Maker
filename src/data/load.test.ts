// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { ordersDataSource, type ColumnField, type DataSource } from '../spec/index.ts';
import { isAbortError, type QueryEngine } from './engine.ts';
import { setFieldDataType, setFieldHidden, setFieldRole, renameField } from './fields.ts';
import {
    buildViewSql,
    exportParquet,
    formatOfFile,
    idFromFileName,
    loadDataSource,
    refreshView,
} from './load.ts';
import { createNodeEngine } from './nodeEngine.ts';

const ordersCsv = readFileSync(new URL('../../fixtures/orders.csv', import.meta.url));
const bigCsvUrl = new URL('../../fixtures/orders-1m.csv', import.meta.url);

let engine: QueryEngine;

beforeAll(async () => {
    engine = await createNodeEngine();
});

afterAll(async () => {
    await engine.close();
});

// Query results as plain objects, with BigInts turned into numbers
async function rows(sql: string): Promise<Record<string, unknown>[]> {
    const result = await engine.run(sql);
    return result.arrow.toArray().map((row) => {
        const plain: Record<string, unknown> = row.toJSON();
        for (const key of Object.keys(plain)) {
            if (typeof plain[key] === 'bigint') plain[key] = Number(plain[key]);
        }
        return plain;
    });
}

function textFile(name: string, text: string) {
    return { name, bytes: new TextEncoder().encode(text) };
}

describe('file names', () => {
    it('finds the format from the extension', () => {
        expect(formatOfFile('orders.CSV')).toBe('csv');
        expect(formatOfFile('a.tsv')).toBe('csv');
        expect(formatOfFile('a.parquet')).toBe('parquet');
        expect(formatOfFile('a.ndjson')).toBe('json');
        expect(() => formatOfFile('a.xlsx')).toThrow(/not a CSV/);
    });

    it('makes ids from file names', () => {
        expect(idFromFileName('orders.csv')).toBe('orders');
        expect(idFromFileName('Orders 2024 (final).csv')).toBe('orders_2024_final');
        expect(idFromFileName('Łódź.csv')).toBe('łódź');
        expect(idFromFileName('---.csv')).toBe('data');
    });
});

describe('loadDataSource with orders.csv', () => {
    let orders: DataSource;

    beforeAll(async () => {
        orders = await loadDataSource(engine, { name: 'orders.csv', bytes: ordersCsv });
    });

    it('describes the file', () => {
        expect(orders).toMatchObject({
            id: 'orders',
            name: 'Orders',
            connection: { kind: 'file', fileName: 'orders.csv', format: 'csv', embedded: false },
            transforms: [],
            weekStart: 'sunday',
        });
    });

    it('infers the same ids, types and roles as the spec example', () => {
        // The example is hand-written; it only differs in names, discount's AVG and geo roles
        const pick = (ds: DataSource) =>
            ds.fields.map(({ id, dataType, role, kind }) => ({ id, dataType, role, kind }));
        expect(pick(orders)).toEqual(pick(ordersDataSource));
    });

    it('sums measures and gives state and city a geographic role', () => {
        const byId = new Map(orders.fields.map((f) => [f.id, f]));
        expect(byId.get('sales')?.defaultAggregation).toBe('sum');
        expect(byId.get('state')?.geoRole).toBe('state');
        expect(byId.get('city')?.geoRole).toBe('city');
        expect(byId.get('sub_category')?.name).toBe('Sub Category');
    });

    it('answers sales by region from the view', async () => {
        const result = await rows(
            'SELECT "region", round(SUM("sales"), 2) AS sum_sales FROM "dsv_orders" ' +
                'GROUP BY ALL ORDER BY "region"',
        );
        const expected = JSON.parse(
            readFileSync(
                new URL('../../fixtures/expected/sales-by-region.json', import.meta.url),
                'utf8',
            ),
        );
        expect(result).toEqual(expected.result);
    });

    it('keeps nulls, the leap day and unicode values', async () => {
        const [counts] = await rows(
            'SELECT count(*) - count("ship_date") AS null_ship, ' +
                'count(*) - count("profit") AS null_profit, ' +
                'count(*) FILTER (WHERE "order_date" = DATE \'2024-02-29\') AS leap_day, ' +
                'count(*) FILTER (WHERE "city" = \'東京\') AS tokyo FROM "dsv_orders"',
        );
        // ORD-1028 (the leap day) has two lines, and 東京 has four
        expect(counts).toEqual({ null_ship: 1, null_profit: 2, leap_day: 2, tokyo: 4 });
    });

    it('casts a field in the view after its type changes', async () => {
        const asText = setFieldDataType(orders, 'quantity', 'string');
        await refreshView(engine, asText);
        const [row] = await rows('SELECT typeof("quantity") AS type FROM "dsv_orders" LIMIT 1');
        expect(row!.type).toBe('VARCHAR');

        // Back to a number: no cast any more
        await refreshView(engine, orders);
        const [back] = await rows('SELECT typeof("quantity") AS type FROM "dsv_orders" LIMIT 1');
        expect(back!.type).toBe('BIGINT');
    });

    it("keeps the user's changes when the file is loaded again", async () => {
        let edited = renameField(orders, 'sales', 'Revenue');
        edited = setFieldHidden(edited, 'order_id', true);
        edited = setFieldRole(edited, 'quantity', 'dimension');
        edited = setFieldDataType(edited, 'discount', 'string');

        const changedCsv = ordersCsv.toString().replace(/,profit\n/, ',profit_ratio\n');
        const reloaded = await loadDataSource(engine, textFile('orders.csv', changedCsv), edited);
        const byId = new Map(reloaded.fields.map((f) => [f.id, f]));

        expect(byId.get('sales')?.name).toBe('Revenue');
        expect(byId.get('order_id')?.hidden).toBe(true);
        expect(byId.get('quantity')?.role).toBe('dimension');
        expect(byId.get('discount')?.dataType).toBe('string');
        // profit is gone, profit_ratio is new
        expect(byId.has('profit')).toBe(false);
        expect(byId.get('profit_ratio')?.role).toBe('measure');

        const [row] = await rows('SELECT typeof("discount") AS type FROM "dsv_orders" LIMIT 1');
        expect(row!.type).toBe('VARCHAR');
        await loadDataSource(engine, { name: 'orders.csv', bytes: ordersCsv });
    });
});

describe('loadDataSource edge cases', () => {
    it('reads dates stored as text and nulls out values that are not dates', async () => {
        const csv = 'when,label\n2024-02-29,a\n2023-03-01,b\n,c\n' + '2023-01-01,x\n'.repeat(20);
        // DuckDB already sniffs this as DATE; force text by quoting through JSON instead
        const json = JSON.stringify([
            { when: '2024-02-29' },
            { when: null },
            ...Array.from({ length: 19 }, () => ({ when: '2023-01-01' })),
            { when: 'soon' },
        ]);
        const fromCsv = await loadDataSource(engine, textFile('dates.csv', csv));
        expect(fromCsv.fields[0]).toMatchObject({ id: 'when', dataType: 'date' });

        const fromJson = await loadDataSource(engine, textFile('dates.json', json));
        expect(fromJson.fields[0]).toMatchObject({ id: 'when', dataType: 'date' });
        const result = await rows(
            'SELECT count("when") AS dates, count(*) FILTER (WHERE "when" = DATE \'2024-02-29\') ' +
                'AS leap FROM "dsv_dates"',
        );
        // 'soon' became null, like Tableau does with values that don't fit
        expect(result).toEqual([{ dates: 20, leap: 1 }]);
    });

    it('keeps a mixed column as text and codes with leading zeros as text', async () => {
        const csv = 'mixed,code,amount\n1,00123,5\nabc,00456,6\n3,00789,\n';
        const dataSource = await loadDataSource(engine, textFile('mixed.csv', csv));
        const types = Object.fromEntries(dataSource.fields.map((f) => [f.id, f.dataType]));
        expect(types).toEqual({ mixed: 'string', code: 'string', amount: 'integer' });
    });

    it('finds the right type when a bad value comes after the rows DuckDB samples', async () => {
        const csv = 'n\n' + '1\n'.repeat(30_000) + 'oops\n';
        const dataSource = await loadDataSource(engine, textFile('late.csv', csv));
        // 30,000 numbers and one word: the numbers win and the word becomes null
        expect(dataSource.fields[0]).toMatchObject({ dataType: 'integer', role: 'measure' });
        expect(await rows('SELECT count(*) AS n, count("n") AS numbers FROM "dsv_late"')).toEqual([
            { n: 30_001, numbers: 30_000 },
        ]);
    });

    it('handles an all-null column, unicode headers and booleans', async () => {
        const csv = 'Stadt_Zürich,nothing,returned\nZürich,,true\n東京,,false\n';
        const dataSource = await loadDataSource(engine, textFile('places.csv', csv));
        expect(dataSource.fields).toMatchObject([
            { id: 'Stadt_Zürich', name: 'Stadt Zürich', dataType: 'string' },
            { id: 'nothing', dataType: 'string', role: 'dimension' },
            { id: 'returned', dataType: 'boolean', role: 'dimension' },
        ]);
        expect(await rows('SELECT "Stadt_Zürich" AS city FROM "dsv_places"')).toEqual([
            { city: 'Zürich' },
            { city: '東京' },
        ]);
    });

    it('applies extract filters when the table is built', async () => {
        const dataSource = await loadDataSource(
            engine,
            { name: 'orders.csv', bytes: ordersCsv },
            undefined,
            { id: 'east', extractWhere: `"region" = 'East'` },
        );
        expect(dataSource.id).toBe('east');
        expect(await rows('SELECT DISTINCT "region" FROM "dsv_east"')).toEqual([
            { region: 'East' },
        ]);
    });

    it('round-trips through Parquet', async () => {
        const bytes = await exportParquet(engine, 'orders');
        expect(bytes.length).toBeGreaterThan(0);
        const dataSource = await loadDataSource(engine, { name: 'orders_copy.parquet', bytes });
        expect(dataSource.connection).toMatchObject({ format: 'parquet' });
        expect(await rows('SELECT count(*) AS n FROM "dsv_orders_copy"')).toEqual([{ n: 50 }]);
    });

    it('refuses to read anything outside its own files', async () => {
        await expect(
            engine.run("SELECT * FROM read_csv('https://example.com/a.csv')"),
        ).rejects.toThrow(/disabled by configuration/);
    });
});

describe('buildViewSql', () => {
    it('quotes names and only casts changed types', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            fields: [
                { ...(ordersDataSource.fields[0] as ColumnField), id: 'a"b' },
                { ...ordersDataSource.fields[11]!, dataType: 'string' },
            ],
        };
        const sql = buildViewSql(dataSource, [
            { name: 'order_id', sqlType: 'VARCHAR' },
            { name: 'sales', sqlType: 'DOUBLE' },
        ]);
        expect(sql).toBe(
            'CREATE OR REPLACE VIEW "dsv_orders" AS SELECT "order_id" AS "a""b", ' +
                'TRY_CAST("sales" AS VARCHAR) AS "sales" FROM "ds_orders"',
        );
    });

    it('fails clearly when a column is missing', () => {
        expect(() => buildViewSql(ordersDataSource, [])).toThrow(/order_id/);
    });
});

describe('engine', () => {
    it('reports columns, rows and time', async () => {
        const result = await engine.run("SELECT 1::INTEGER AS a, 'x' AS b, 2.5::DOUBLE AS c");
        expect(result.columns).toEqual([
            { name: 'a', sqlType: 'INTEGER' },
            { name: 'b', sqlType: 'VARCHAR' },
            { name: 'c', sqlType: 'DOUBLE' },
        ]);
        expect(result.rowCount).toBe(1);
        expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    });

    it('rejects an aborted query with an AbortError', async () => {
        const controller = new AbortController();
        controller.abort();
        const error = await engine.run('SELECT 1', { signal: controller.signal }).catch((e) => e);
        expect(isAbortError(error)).toBe(true);
    });

    it('shares one promise for the same SQL in flight', () => {
        const first = engine.run('SELECT 42 AS answer');
        expect(engine.run('SELECT 42 AS answer')).toBe(first);
        return first;
    });
});

// Only runs when the 1M-row file was generated: node fixtures/scripts/generate-orders.js
describe.skipIf(!existsSync(bigCsvUrl))('1M rows', () => {
    it('loads and groups', { timeout: 300_000 }, async () => {
        const bytes = readFileSync(bigCsvUrl);
        const start = performance.now();
        const dataSource = await loadDataSource(engine, { name: 'orders-1m.csv', bytes });
        const loadMs = performance.now() - start;

        const pick = (ds: DataSource) =>
            ds.fields.map(({ id, dataType, role }) => ({ id, dataType, role }));
        expect(pick(dataSource)).toEqual(pick(ordersDataSource));

        const result = await engine.run(
            'SELECT "region", SUM("sales") AS sales FROM "dsv_orders_1m" GROUP BY ALL',
        );
        const [count] = await rows('SELECT count(*) AS n FROM "dsv_orders_1m"');
        expect(count).toEqual({ n: 1_000_000 });
        console.info(
            `1M rows (Node, blocking build): load ${Math.round(loadMs)} ms, ` +
                `GROUP BY region ${Math.round(result.elapsedMs)} ms`,
        );
    });
});
