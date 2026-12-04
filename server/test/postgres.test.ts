// The server against a real Postgres (skipped without DM_TEST_PG_HOST, see pg.ts):
// connecting, browsing, extract and live mode answering fixtures/expected the same way
// DuckDB does, and the security rules that need a database to prove.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compile } from '../../src/compiler/compile.ts';
import { runPostSteps } from '../../src/compiler/assemble.ts';
import { plainRows } from '../../src/compiler/duckdbTesting.ts';
import type { Row } from '../../src/compiler/types.ts';
import type { QueryEngine } from '../../src/data/engine.ts';
import { createNodeEngine } from '../../src/data/nodeEngine.ts';
import {
    createServerClient,
    ServerError,
    type ServerClient,
    type ServerConnection,
} from '../../src/data/serverClient.ts';
import {
    loadServerTable,
    withServerSources,
    type ServerAwareEngine,
} from '../../src/data/serverSource.ts';
import { ordersSheet, ordersWorkbook } from '../../src/spec/examples/orders.ts';
import type { CalcField, DataSource, Pill, Scalar, Sheet } from '../../src/spec/index.ts';
import { packWorkbook, unpackWorkbook } from '../../src/workbook/pack.ts';
import { saveWorkbook } from '../../src/workbook/save.ts';
import { runLive } from '../src/run.ts';
import {
    adminConfig,
    countOrders,
    countRows,
    hasPostgres,
    testDatabase,
    type TestDatabase,
} from './pg.ts';
import { startServer, type TestServer } from './serve.ts';

const expectedFolder = path.resolve(import.meta.dirname, '../../fixtures/expected');

// --- The fixtures/expected cases, as in src/compiler/duckdb.test.ts ---

interface Key {
    pill: string;
    column?: string;
    format?: (value: Scalar) => Scalar;
    tolerance?: number;
}

interface Case {
    file: string;
    sheet: Partial<Sheet>;
    keys: Record<string, Key>;
    calcs?: CalcField[];
    // Must run on Postgres, not fall back to an extract
    live: boolean;
}

const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});
const sum = (id: string, field: string): Pill => ({ id, field, aggregation: 'sum' });
const asMeasure = (id: string, field: string, aggregation: Pill['aggregation']): Pill => ({
    id,
    field,
    role: 'measure',
    aggregation,
});
const label = (pills: Pill[]) => [
    { id: 'l1', markType: 'auto' as const, encodings: { label: pills, detail: [], tooltip: [] } },
];
const calc = (id: string, name: string, formula: string, aggregate: boolean): CalcField => ({
    id,
    name,
    source: 'calc',
    formula,
    dataType: aggregate ? 'float' : 'integer',
    role: 'measure',
    kind: 'continuous',
    defaultAggregation: aggregate ? 'agg' : 'sum',
});
const fourDecimals = 0.00005;

const cases: Case[] = [
    {
        file: 'sales-by-region',
        sheet: { rows: [dim('p1', 'region')], columns: [sum('p2', 'sales')] },
        keys: { region: { pill: 'p1' }, sum_sales: { pill: 'p2' } },
        live: true,
    },
    {
        // Unicode cities and a null city: code point order, null last, like DuckDB
        file: 'sales-by-city',
        sheet: { rows: [dim('p1', 'city')], columns: [sum('p2', 'sales')] },
        keys: { city: { pill: 'p1' }, sum_sales: { pill: 'p2' } },
        live: true,
    },
    {
        file: 'avg-discount-by-sub-category',
        sheet: {
            rows: [dim('p1', 'sub_category')],
            columns: [{ id: 'p2', field: 'discount', aggregation: 'avg' }],
        },
        keys: {
            sub_category: { pill: 'p1' },
            avg_discount: { pill: 'p2', tolerance: fourDecimals },
        },
        live: true,
    },
    {
        file: 'orders-by-segment',
        sheet: {
            rows: [dim('p1', 'segment')],
            layers: label([
                asMeasure('p2', 'order_id', 'countd'),
                asMeasure('p3', 'order_id', 'count'),
                sum('p4', 'quantity'),
            ]),
        },
        keys: {
            segment: { pill: 'p1' },
            countd_orders: { pill: 'p2' },
            count_lines: { pill: 'p3' },
            sum_quantity: { pill: 'p4' },
        },
        live: true,
    },
    {
        file: 'sales-by-year',
        sheet: {
            columns: [dim('p1', 'order_date', { date: { mode: 'part', part: 'year' } })],
            rows: [sum('p2', 'sales'), sum('p3', 'profit')],
        },
        keys: {
            year: { pill: 'p1', format: (value) => String(value) },
            sum_sales: { pill: 'p2' },
            sum_profit: { pill: 'p3' },
        },
        live: true,
    },
    {
        file: 'sales-by-month',
        sheet: {
            columns: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
            rows: [sum('p2', 'sales')],
        },
        keys: {
            month: { pill: 'p1', format: (value) => String(value).slice(0, 7) },
            sum_sales: { pill: 'p2' },
        },
        live: true,
    },
    {
        file: 'sales-profit-by-region-category',
        sheet: {
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            layers: label([sum('p3', 'sales'), sum('p4', 'profit')]),
        },
        keys: {
            region: { pill: 'p1' },
            category: { pill: 'p2' },
            sum_sales: { pill: 'p3' },
            sum_profit: { pill: 'p4' },
        },
        live: true,
    },
    {
        file: 'grand-totals',
        sheet: {
            layers: label([
                asMeasure('p1', 'order_id', 'count'),
                asMeasure('p2', 'order_id', 'countd'),
                asMeasure('p3', 'customer_name', 'countd'),
                sum('p4', 'sales'),
                sum('p5', 'quantity'),
                sum('p6', 'profit'),
                { id: 'p7', field: 'profit', aggregation: 'count' },
                { id: 'p8', field: 'discount', aggregation: 'avg' },
                { ...asMeasure('p9', 'order_date', 'min'), date: { mode: 'exact' } },
                { ...asMeasure('p10', 'order_date', 'max'), date: { mode: 'exact' } },
            ]),
        },
        keys: {
            count_rows: { pill: 'p1' },
            countd_orders: { pill: 'p2' },
            countd_customers: { pill: 'p3' },
            sum_sales: { pill: 'p4' },
            sum_quantity: { pill: 'p5' },
            sum_profit: { pill: 'p6' },
            count_profit: { pill: 'p7' },
            avg_discount: { pill: 'p8', tolerance: fourDecimals },
            min_order_date: { pill: 'p9' },
            max_order_date: { pill: 'p10' },
        },
        live: true,
    },
    {
        // An aggregate calc: SUM / SUM, divided as floating point on both sides
        file: 'profit-ratio-by-category',
        calcs: [calc('profit_ratio', 'Profit Ratio', 'SUM([Profit]) / SUM([Sales])', true)],
        sheet: {
            rows: [dim('p1', 'category')],
            layers: label([
                sum('p2', 'sales'),
                sum('p3', 'profit'),
                { id: 'p4', field: 'profit_ratio', aggregation: 'agg' },
            ]),
        },
        keys: {
            category: { pill: 'p1' },
            sum_sales: { pill: 'p2' },
            sum_profit: { pill: 'p3' },
            profit_ratio: { pill: 'p4', tolerance: fourDecimals },
        },
        live: true,
    },
    {
        // A table calc runs after the query, in JS: the live part is a plain month query
        file: 'running-total-sales-by-month',
        sheet: {
            rows: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
            layers: label([
                sum('p2', 'sales'),
                {
                    ...sum('p3', 'sales'),
                    tableCalc: {
                        quick: { type: 'runningTotal', aggregation: 'sum' },
                        compute: { using: 'tableDown' },
                    },
                },
            ]),
        },
        keys: {
            month: { pill: 'p1', format: (value) => String(value).slice(0, 7) },
            sum_sales: { pill: 'p2' },
            running_sum_sales: { pill: 'p3', column: '$tc_p3' },
        },
        live: true,
    },
    {
        // DATEDIFF compiles to DuckDB's date_diff(): outside the subset, so an extract
        // answers, with the same numbers
        file: 'avg-days-to-ship-by-region',
        calcs: [
            calc(
                'days_to_ship',
                'Days to Ship',
                "DATEDIFF('day', [Order Date], [Ship Date])",
                false,
            ),
        ],
        sheet: {
            rows: [dim('p1', 'region')],
            columns: [{ id: 'p2', field: 'days_to_ship', aggregation: 'avg' }],
        },
        keys: { region: { pill: 'p1' }, avg_days_to_ship: { pill: 'p2', tolerance: fourDecimals } },
        live: false,
    },
];

function expectedRows(file: string): Record<string, Scalar>[] {
    return JSON.parse(fs.readFileSync(path.join(expectedFolder, `${file}.json`), 'utf8')).result;
}

async function answer(engine: QueryEngine, dataSource: DataSource, testCase: Case): Promise<Row[]> {
    const sheet = ordersSheet('sheet1', testCase.file, testCase.sheet);
    const withCalcs = { ...dataSource, fields: [...dataSource.fields, ...(testCase.calcs ?? [])] };
    const compiled = compile(sheet, withCalcs);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const result = await engine.run(compiled.sql!);
    const rows = runPostSteps(compiled.plan.post, plainRows(result.arrow));
    // Back to the fixture's names
    return rows.map((row) =>
        Object.fromEntries(
            Object.entries(testCase.keys).map(([key, spec]) => {
                const column =
                    spec.column ??
                    compiled.plan.columns.find((c) => c.pills.includes(spec.pill))?.name;
                const raw = row[column!] ?? null;
                return [key, spec.format ? spec.format(raw) : raw];
            }),
        ),
    );
}

function checkRows(testCase: Case, rows: Row[]) {
    const expected = expectedRows(testCase.file);
    expect(rows).toHaveLength(expected.length);
    expected.forEach((want, index) => {
        for (const [key, spec] of Object.entries(testCase.keys)) {
            const actual = rows[index]![key];
            const where = `${testCase.file} row ${index} ${key}`;
            if (typeof want[key] === 'number' && typeof actual === 'number') {
                expect(Math.abs(actual - want[key]), where).toBeLessThanOrEqual(
                    spec.tolerance ?? 0.005,
                );
            } else {
                expect(actual, where).toEqual(want[key]);
            }
        }
    });
}

// --- The tests ---

describe.skipIf(!hasPostgres)('the server on Postgres', () => {
    let server: TestServer;
    let client: ServerClient;
    let db: TestDatabase;
    let connection: ServerConnection;

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        db = testDatabase();
        server = await startServer({ statementTimeoutMs: 15_000 });
        client = createServerClient({ url: server.url, token: server.token });
        connection = await client.connect({
            host: db.host,
            port: db.port,
            database: db.database,
            user: db.reader.user,
            password: db.reader.password,
            sslMode: 'disable',
        });
    });

    afterAll(async () => {
        await server?.close();
        vi.restoreAllMocks();
    });

    describe('connecting', () => {
        it('gives back host:port, database and user, never the password', () => {
            expect(connection).toEqual({
                id: expect.any(String),
                server: `${db.host}:${db.port}`,
                database: db.database,
                user: 'dm_reader',
            });
            expect(JSON.stringify(connection)).not.toContain(db.reader.password);
        });

        it('says a wrong password is wrong, without repeating it', async () => {
            const wrong = `wrong-${randomBytes(9).toString('base64url')}`;
            const error = await client
                .connect({
                    host: db.host,
                    port: db.port,
                    database: db.database,
                    user: 'dm_reader',
                    password: wrong,
                    sslMode: 'disable',
                })
                .catch((e: unknown) => e);
            expect(error).toBeInstanceOf(ServerError);
            expect((error as ServerError).code).toBe('connect_failed');
            expect((error as ServerError).message).toBe(
                'Postgres rejected the user name or password',
            );
            expect((error as ServerError).message).not.toContain(wrong);
        });

        it('says an unreachable database is unreachable, with host:port only', async () => {
            const error = (await client
                .connect({
                    host: '127.0.0.1',
                    port: 1,
                    database: 'x',
                    user: 'y',
                    password: randomBytes(12).toString('base64url'),
                    sslMode: 'disable',
                })
                .catch((e: unknown) => e)) as ServerError;
            expect(error.code).toBe('connect_failed');
            expect(error.message).toBe('Could not reach a database at 127.0.0.1:1');
        });
    });

    describe('browsing', () => {
        it('lists the schemas and the tables the reader may read', async () => {
            expect(await client.schemas(connection.id)).toContain('public');
            const tables = await client.tables(connection.id, 'public');
            const names = tables.map((table) => table.name);
            expect(names).toContain('orders');
            expect(tables.find((table) => table.name === 'slow_orders')?.kind).toBe('view');
            // No SELECT grant, so not listed
            expect(names).not.toContain('secret_notes');
        });

        it('only extracts a table found in the catalog', async () => {
            const error = (await client
                .extract(connection.id, { schema: 'public', table: 'orders"; DROP TABLE x; --' })
                .catch((e: unknown) => e)) as ServerError;
            expect(error.code).toBe('not_found');
            const secret = (await client
                .extract(connection.id, { schema: 'public', table: 'secret_notes' })
                .catch((e: unknown) => e)) as ServerError;
            expect(secret.code).toBe('not_found');
        });
    });

    describe('extract mode', () => {
        let engine: QueryEngine;
        let orders: DataSource;

        beforeAll(async () => {
            engine = await createNodeEngine();
            orders = await loadServerTable(engine, {
                client,
                connection,
                schema: 'public',
                table: 'orders',
                mode: 'extract',
            });
        });

        afterAll(() => engine?.close());

        it('makes a data source that stores only a reference to the table', () => {
            expect(orders.id).toBe('orders');
            expect(orders.connection).toEqual({
                kind: 'server',
                server: `${db.host}:${db.port}`,
                database: db.database,
                table: 'public.orders',
                mode: 'extract',
            });
            const field = (id: string) => orders.fields.find((f) => f.id === id);
            expect(field('region')).toMatchObject({ dataType: 'string', role: 'dimension' });
            expect(field('sales')).toMatchObject({ dataType: 'float', role: 'measure' });
            expect(field('quantity')).toMatchObject({ dataType: 'integer', role: 'measure' });
            expect(field('order_date')).toMatchObject({ dataType: 'date', role: 'dimension' });
        });

        for (const testCase of cases) {
            it(`answers ${testCase.file}`, async () => {
                checkRows(testCase, await answer(engine, orders, testCase));
            });
        }

        it('keeps the password out of a saved .dmw and .dmwx', async () => {
            const workbook = ordersWorkbook(
                [ordersSheet('sheet1', 'Sales', cases[0]!.sheet)],
                orders,
            );
            const dmw = saveWorkbook(workbook);
            expect(dmw).not.toContain(db.reader.password);
            expect(dmw).not.toContain('dm_reader');
            expect(dmw).not.toContain(server.token);

            const dmwx = await packWorkbook(workbook, async () => new Uint8Array());
            const bytes = Buffer.from(dmwx);
            expect(bytes.includes(db.reader.password)).toBe(false);
            expect(bytes.includes(server.token)).toBe(false);
            const unpacked = unpackWorkbook(dmwx);
            expect(unpacked.ok).toBe(true);
        });
    });

    describe('live mode', () => {
        let local: QueryEngine;
        let engine: ServerAwareEngine;
        let orders: DataSource;
        const notices: (string | null)[] = [];

        beforeAll(async () => {
            local = await createNodeEngine();
            engine = withServerSources(local, (_id, message) => notices.push(message));
            orders = await loadServerTable(engine, {
                client,
                connection,
                schema: 'public',
                table: 'orders',
                mode: 'live',
            });
            engine.bindLive({ client, connectionId: connection.id, dataSource: orders });
        });

        afterAll(() => local?.close());

        it('keeps no local copy of the data', async () => {
            expect(orders.connection).toMatchObject({ kind: 'server', mode: 'live' });
            await expect(local.run('SELECT * FROM "ds_orders"')).rejects.toThrow();
        });

        for (const testCase of cases) {
            it(`answers ${testCase.file} ${testCase.live ? 'on Postgres' : 'on an extract'}`, async () => {
                notices.length = 0;
                checkRows(testCase, await answer(engine, orders, testCase));
                if (testCase.live) {
                    expect(notices).toEqual([null]);
                } else {
                    expect(notices[0]).toMatch(
                        /^Live mode can't run this view on the database yet/,
                    );
                }
            });
        }

        function liveQuery(sql: string, table = 'orders') {
            return client.query(connection.id, {
                sql,
                source: {
                    view: 'dsv_orders',
                    schema: 'public',
                    table,
                    columns: [
                        { id: 'region', column: 'region' },
                        { id: 'sales', column: 'sales' },
                    ],
                },
            });
        }

        it('refuses a write statement', async () => {
            const error = (await liveQuery('DELETE FROM "dsv_orders"').catch(
                (e: unknown) => e,
            )) as ServerError;
            expect(error.code).toBe('refused');
            const hidden = (await liveQuery(
                'WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone',
            ).catch((e: unknown) => e)) as ServerError;
            expect(hidden.code).toBe('refused');
            expect(await countOrders()).toBe(50);
        });

        it('refuses a ;-chained statement', async () => {
            const error = (await liveQuery('SELECT * FROM "dsv_orders"; DELETE FROM orders').catch(
                (e: unknown) => e,
            )) as ServerError;
            expect(error.code).toBe('refused');
            expect(error.message).toMatch(/one statement/);
            expect(await countOrders()).toBe(50);
        });

        it('refuses reading another table', async () => {
            const error = (await liveQuery('SELECT * FROM "secret_notes"').catch(
                (e: unknown) => e,
            )) as ServerError;
            expect(error.code).toBe('refused');
        });

        it('still can not write if a write got past the translator', async () => {
            // Straight to the runner: the cursor only takes a SELECT, the transaction is
            // read only, and the extended protocol takes one statement
            const pool = server.app.registry.get(connection.id).pool;
            const limits = { timeoutMs: 5_000, maxRows: 10, maxBytes: 1_000_000 };
            await expect(runLive(pool, 'DELETE FROM public.orders', limits)).rejects.toThrow();
            await expect(
                runLive(pool, 'SELECT 1; DELETE FROM public.orders', limits),
            ).rejects.toThrow();
            await expect(
                runLive(
                    pool,
                    'WITH gone AS (DELETE FROM public.orders RETURNING 1) SELECT * FROM gone',
                    limits,
                ),
            ).rejects.toThrow(/data-modifying/);
            // A write inside a function gets past the cursor rule: the transaction stops it
            await expect(runLive(pool, 'SELECT public.dm_write()', limits)).rejects.toThrow(
                /read-only transaction/,
            );
            expect(await countOrders()).toBe(50);
            expect(await countRows('secret_notes')).toBe(1);
        });

        it('refuses a result over the row limit instead of cutting it short', async () => {
            const pool = server.app.registry.get(connection.id).pool;
            const error = (await runLive(pool, 'SELECT * FROM public.orders', {
                timeoutMs: 5_000,
                maxRows: 10,
                maxBytes: 1_000_000,
            }).catch((e: unknown) => e)) as Error;
            expect(error.message).toMatch(/more than 10 rows/);
        });

        it('refuses a result over the byte limit while the rows arrive', async () => {
            const pool = server.app.registry.get(connection.id).pool;
            const error = (await runLive(pool, 'SELECT * FROM public.many_orders', {
                timeoutMs: 15_000,
                maxRows: 1_000_000,
                maxBytes: 100_000,
            }).catch((e: unknown) => e)) as Error;
            expect(error.message).toMatch(/too large/);
        });

        it('plans a chain of CTEs level by level, never folded into one', async () => {
            // Folded, each level would hold four copies of the one before: 4^12 copies at
            // the end, gigabytes to plan. Materialized, it is twelve small steps.
            let sql = 'WITH w0 AS (SELECT 1 AS p FROM "dsv_orders" LIMIT 1)';
            for (let i = 1; i <= 12; i++)
                sql += `, w${i} AS (SELECT p + p + p + p AS p FROM w${i - 1})`;
            sql += ' SELECT p FROM w12';
            const start = performance.now();
            const result = await liveQuery(sql);
            expect(performance.now() - start).toBeLessThan(5_000);
            expect(Number(result.arrow.getChild('p')!.get(0))).toBe(4 ** 12);
        });

        it('never calls a function written as relation.column', async () => {
            // Postgres reads a."row_to_json" as row_to_json(a) when a has no such column
            for (const sql of [
                'SELECT a."row_to_json" FROM "dsv_orders" AS a',
                'SELECT a."json_agg" FROM "dsv_orders" AS a',
            ]) {
                const error = (await liveQuery(sql).catch((e: unknown) => e)) as ServerError;
                expect(error.code).toBe('unsupported');
                expect(error.message).toMatch(/name of a function/);
            }
        });
    });

    describe("Postgres' own schemas", () => {
        it('are never listed or read', async () => {
            expect(await client.schemas(connection.id)).not.toContain('pg_catalog');
            expect(await client.tables(connection.id, 'pg_catalog')).toEqual([]);
            for (const [schema, table] of [
                ['pg_catalog', 'pg_roles'],
                ['information_schema', 'column_privileges'],
            ] as const) {
                const error = (await client
                    .extract(connection.id, { schema, table })
                    .catch((e: unknown) => e)) as ServerError;
                expect(error.code).toBe('not_found');
            }
        });
    });

    describe('an extract the app gives up on', () => {
        it('stops reading, frees the connection and keeps the server up', async () => {
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown) => unhandled.push(reason);
            process.on('unhandledRejection', onUnhandled);
            const pool = server.app.registry.get(connection.id).pool;
            const { port } = new URL(server.url);
            const body = JSON.stringify({ schema: 'public', table: 'many_orders' });
            // Hang up as soon as the first bytes arrive, like a closed tab
            const hangUp = (delayMs: number) =>
                new Promise<number>((resolve) => {
                    let received = 0;
                    const socket = net.connect(Number(port), '127.0.0.1', () => {
                        socket.write(
                            `POST /api/connections/${connection.id}/extract HTTP/1.1\r\n` +
                                `Host: 127.0.0.1:${port}\r\nAuthorization: Bearer ${server.token}\r\n` +
                                `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
                        );
                    });
                    socket.on('data', (chunk) => {
                        received += chunk.length;
                        socket.pause();
                        setTimeout(() => socket.destroy(), delayMs);
                    });
                    socket.on('close', () => resolve(received));
                    socket.on('error', () => resolve(received));
                });
            try {
                for (const delay of [0, 1, 5, 20]) {
                    expect(await hangUp(delay)).toBeGreaterThan(0);
                }
                // Every client back in the pool, none left idle in a transaction
                await expect
                    .poll(() => pool.totalCount - pool.idleCount, { timeout: 10_000 })
                    .toBe(0);
                const open = await pool.query<{ n: number }>(
                    `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
                     WHERE application_name = 'diagram-maker' AND state LIKE 'idle in transaction%'`,
                );
                expect(open.rows[0]!.n).toBe(0);
                expect(unhandled).toEqual([]);
                expect(await client.schemas(connection.id)).toContain('public');
            } finally {
                process.off('unhandledRejection', onUnhandled);
            }
        });

        it('streams a whole table of many batches', async () => {
            const bytes = await client.extract(connection.id, {
                schema: 'public',
                table: 'many_orders',
            });
            const engine = await createNodeEngine();
            try {
                await engine.insertArrow('many', bytes);
                const result = await engine.run('SELECT count(*) AS n FROM many');
                expect(Number(result.arrow.getChild('n')!.get(0))).toBe(100_000);
            } finally {
                await engine.close();
            }
        });
    });

    describe('a login pinned on the server', () => {
        let pinned: TestServer;
        let pinnedClient: ServerClient;

        beforeAll(async () => {
            pinned = await startServer({
                pinned: {
                    host: db.host,
                    port: db.port,
                    database: db.database,
                    user: db.reader.user,
                    password: db.reader.password,
                    // The test database has no SSL
                    sslMode: 'disable',
                },
            });
            pinnedClient = createServerClient({ url: pinned.url, token: pinned.token });
        });

        afterAll(() => pinned?.close());

        it('connects without the password going through the app', async () => {
            const login = {
                host: db.host,
                port: db.port,
                database: db.database,
                user: db.reader.user,
                sslMode: 'disable' as const,
            };
            const connected = await pinnedClient.connect(login);
            expect(connected.user).toBe(db.reader.user);
            expect(await pinnedClient.schemas(connected.id)).toContain('public');
        });

        it('uses the pinned password for that exact login only', async () => {
            const error = (await pinnedClient
                .connect({
                    host: db.host,
                    port: db.port,
                    database: db.database,
                    // Another login: the pinned password is not sent, so Postgres refuses
                    user: String(adminConfig()!.user),
                    sslMode: 'disable',
                })
                .catch((e: unknown) => e)) as ServerError;
            expect(error.code).toBe('connect_failed');
        });
    });

    describe('statement timeout', () => {
        let quick: TestServer;

        beforeAll(async () => {
            quick = await startServer({ statementTimeoutMs: 300 });
        });

        afterAll(() => quick?.close());

        it('stops a live query that runs too long', async () => {
            const quickClient = createServerClient({ url: quick.url, token: quick.token });
            const slow = await quickClient.connect({
                host: db.host,
                port: db.port,
                database: db.database,
                user: db.reader.user,
                password: db.reader.password,
                sslMode: 'disable',
            });
            const start = performance.now();
            // slow_orders waits 0.2 s per row: 10 s for the whole table
            const error = (await quickClient
                .query(slow.id, {
                    sql: 'SELECT "region", SUM("sales") AS "m0" FROM "dsv_slow" GROUP BY ALL',
                    source: {
                        view: 'dsv_slow',
                        schema: 'public',
                        table: 'slow_orders',
                        columns: [
                            { id: 'region', column: 'region' },
                            { id: 'sales', column: 'sales' },
                        ],
                    },
                })
                .catch((e: unknown) => e)) as ServerError;
            expect(error.code).toBe('timeout');
            expect(performance.now() - start).toBeLessThan(5_000);
        });
    });
});
