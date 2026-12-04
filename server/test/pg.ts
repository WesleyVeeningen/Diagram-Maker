// The test database, for the server tests and the Postgres e2e test. Needs a real Postgres:
// the `postgres` service container in CI, or Docker / a local install. Set:
//   DM_TEST_PG_HOST, DM_TEST_PG_PORT, DM_TEST_PG_USER, DM_TEST_PG_PASSWORD, DM_TEST_PG_DATABASE
// for an admin user. Without DM_TEST_PG_HOST the Postgres tests are skipped.
//
// setUpDatabase() loads fixtures/orders.csv into public.orders and makes the read-only role
// the README recommends (dm_reader). The app always connects as that role in tests.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export const ordersCsv = path.resolve(import.meta.dirname, '../../fixtures/orders.csv');

export interface TestDatabase {
    host: string;
    port: number;
    database: string;
    // The read-only role the app logs in as
    reader: { user: string; password: string };
}

export function adminConfig(): pg.ClientConfig | null {
    const host = process.env.DM_TEST_PG_HOST;
    if (!host) return null;
    return {
        host,
        port: Number(process.env.DM_TEST_PG_PORT ?? 5432),
        user: process.env.DM_TEST_PG_USER ?? 'postgres',
        password: process.env.DM_TEST_PG_PASSWORD,
        database: process.env.DM_TEST_PG_DATABASE ?? 'postgres',
    };
}

export const hasPostgres = adminConfig() !== null;

// Same splitting rules as fixtures/scripts/read-orders.js: "quoted, values" and "" escapes
function splitCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (inQuotes) {
            if (char === '"' && line[i + 1] === '"') {
                current += '"';
                i++;
            } else if (char === '"') inQuotes = false;
            else current += char;
        } else if (char === '"') inQuotes = true;
        else if (char === ',') {
            fields.push(current);
            current = '';
        } else current += char;
    }
    fields.push(current);
    return fields;
}

// orders.csv as rows of text, empty fields as null
export function readOrders(): { columns: string[]; rows: (string | null)[][] } {
    const lines = fs.readFileSync(ordersCsv, 'utf8').trim().split(/\r?\n/);
    const columns = splitCsvLine(lines[0]!);
    const rows = lines.slice(1).map((line) => splitCsvLine(line).map((v) => (v === '' ? null : v)));
    return { columns, rows };
}

const ORDERS_TABLE = `
    CREATE TABLE public.orders (
        order_id text NOT NULL,
        order_date date NOT NULL,
        ship_date date,
        customer_name text,
        region text,
        state text,
        city text,
        category text,
        sub_category text,
        segment text,
        product text,
        sales numeric(12, 2),
        quantity integer,
        discount numeric(4, 2),
        profit numeric(12, 2)
    )`;

/** Loads the fixtures and the reader role. Safe to run again, and from parallel processes. */
export async function setUpDatabase(): Promise<TestDatabase> {
    const config = adminConfig();
    if (!config) throw new Error('Set DM_TEST_PG_HOST (and friends) to run the Postgres tests');
    const password =
        process.env.DM_TEST_PG_READER_PASSWORD || randomBytes(18).toString('base64url');
    const client = new pg.Client(config);
    await client.connect();
    try {
        await client.query('BEGIN');
        // One setup at a time, whoever runs it
        await client.query('SELECT pg_advisory_xact_lock(3232)');
        await client.query('DROP VIEW IF EXISTS public.slow_orders');
        await client.query('DROP VIEW IF EXISTS public.many_orders');
        await client.query('DROP TABLE IF EXISTS public.orders');
        await client.query('DROP TABLE IF EXISTS public.secret_notes');
        await client.query(ORDERS_TABLE);

        const { columns, rows } = readOrders();
        const list = columns.join(', ');
        for (const row of rows) {
            const params = row.map((_, i) => `$${i + 1}`).join(', ');
            await client.query(`INSERT INTO public.orders (${list}) VALUES (${params})`, row);
        }

        // For the statement_timeout test: every row waits 0.2 s, so a full scan takes 10 s
        await client.query(`
            CREATE OR REPLACE FUNCTION public.dm_slow(value text) RETURNS boolean
            LANGUAGE sql VOLATILE AS $$ SELECT true FROM pg_sleep(0.2) $$`);
        await client.query(
            'CREATE VIEW public.slow_orders AS SELECT * FROM public.orders WHERE public.dm_slow(order_id)',
        );
        // 100,000 rows: an extract of it streams many batches
        await client.query(
            'CREATE VIEW public.many_orders AS SELECT o.* FROM public.orders o CROSS JOIN generate_series(1, 2000)',
        );
        // A table the reader may never see
        await client.query('CREATE TABLE public.secret_notes (note text)');
        await client.query(`INSERT INTO public.secret_notes VALUES ('do not leak')`);
        // A write hidden in a function that runs with the owner's rights: only the read-only
        // transaction stands between the reader and the table
        await client.query(`
            CREATE OR REPLACE FUNCTION public.dm_write() RETURNS integer
            LANGUAGE sql VOLATILE SECURITY DEFINER
            AS $$ INSERT INTO public.secret_notes VALUES ('written') RETURNING 1 $$`);

        // The read-only role from server/README.md
        await client.query(`
            DO $$ BEGIN
                IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dm_reader') THEN
                    CREATE ROLE dm_reader LOGIN;
                END IF;
            END $$`);
        await client.query(
            `ALTER ROLE dm_reader WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`,
        );
        await client.query(
            `GRANT CONNECT ON DATABASE ${client.escapeIdentifier(String(config.database))} TO dm_reader`,
        );
        await client.query('GRANT USAGE ON SCHEMA public TO dm_reader');
        await client.query(
            'GRANT SELECT ON public.orders, public.slow_orders, public.many_orders TO dm_reader',
        );
        await client.query('REVOKE ALL ON public.secret_notes FROM dm_reader');
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        await client.end();
    }
    return {
        host: String(config.host),
        port: Number(config.port),
        database: String(config.database),
        reader: { user: 'dm_reader', password },
    };
}

// Rows in a table, read as the admin, to check that nothing was written
export async function countRows(table: 'orders' | 'secret_notes'): Promise<number> {
    const client = new pg.Client(adminConfig()!);
    await client.connect();
    try {
        const result = await client.query<{ n: string }>(
            `SELECT count(*) AS n FROM public.${table}`,
        );
        return Number(result.rows[0]!.n);
    } finally {
        await client.end();
    }
}

export const countOrders = () => countRows('orders');

// The database globalSetup loaded, as the test workers see it
export function testDatabase(): TestDatabase {
    const config = adminConfig();
    const password = process.env.DM_TEST_PG_READER_PASSWORD;
    if (!config || !password) throw new Error('The test database was not set up');
    return {
        host: String(config.host),
        port: Number(config.port),
        database: String(config.database),
        reader: { user: 'dm_reader', password },
    };
}
