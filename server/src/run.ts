// Running SQL on Postgres, always the same careful way:
// - BEGIN READ ONLY, so nothing can write, whatever the SQL says
// - SET LOCAL statement_timeout, so nothing runs forever
// - the query only ever runs as `DECLARE ... CURSOR FOR <query>`, which Postgres accepts
//   for a SELECT and nothing else, sent with the extended protocol, which takes exactly
//   one statement
// - FETCH in chunks, so a limit is checked before a huge result is in memory
// - ROLLBACK at the end, every time
import * as arrow from 'apache-arrow';
import type pg from 'pg';
import { batchBuilder } from './arrow.ts';
import { ApiError } from './errors.ts';
import type { ResolvedTable } from './catalog.ts';
import { quoteIdent } from './sql.ts';

// Every value as Postgres' text: arrow.ts reads it by the column's type
const RAW_TYPES = {
    getTypeParser: () => (value: string) => value,
} as unknown as pg.CustomTypesConfig;

const CURSOR = 'dm_cursor';

interface RawResult {
    fields: { name: string; dataTypeID: number }[];
    rows: (string | null)[][];
}

async function withReadOnly<T>(
    pool: pg.Pool,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error('Bad timeout');
    const client = await pool.connect();
    let healthy = true;
    // The connection dying while we hold it (a database restart) fails the query that is
    // running; without a listener the 'error' event would crash the server
    const lost = () => {
        healthy = false;
    };
    client.on('error', lost);
    // The app gave up (a newer view replaced this one): stop the query in Postgres too
    const cancel = () => {
        const pid = (client as unknown as { processID?: number }).processID;
        if (pid) pool.query('SELECT pg_catalog.pg_cancel_backend($1)', [pid]).catch(() => {});
    };
    signal?.addEventListener('abort', cancel);
    try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
        await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${timeoutMs * 2}`);
        await client.query(`SET LOCAL TIME ZONE 'UTC'`);
        await client.query(`SET LOCAL DateStyle = 'ISO, YMD'`);
        await client.query(`SET LOCAL standard_conforming_strings = on`);
        await client.query(`SET LOCAL extra_float_digits = 3`);
        return await work(client);
    } finally {
        signal?.removeEventListener('abort', cancel);
        if (healthy) {
            try {
                await client.query('ROLLBACK');
            } catch {
                healthy = false;
            }
        }
        // A broken client is closed, never handed to the next query. Its listener stays:
        // a dying socket can still emit 'error' after this.
        if (healthy) client.off('error', lost);
        client.release(!healthy);
    }
}

async function declare(client: pg.PoolClient, sql: string): Promise<void> {
    // One statement only: the extended protocol refuses a second one. (pg supports
    // queryMode, its type definitions don't list it yet.)
    const config = {
        text: `DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${sql}`,
        queryMode: 'extended',
    } as pg.QueryConfig;
    await client.query(config);
}

async function fetchRows(client: pg.PoolClient, count: number): Promise<RawResult> {
    const result = await client.query({
        text: `FETCH FORWARD ${count} FROM ${CURSOR}`,
        rowMode: 'array',
        types: RAW_TYPES,
    });
    return { fields: result.fields, rows: result.rows as (string | null)[][] };
}

export interface LiveLimits {
    timeoutMs: number;
    maxRows: number;
    maxBytes: number;
}

// Postgres sends a whole FETCH at once, and pg holds it in memory before we see a row. So a
// FETCH asks for one row first, then for about CHUNK_BYTES worth by the widest row so far:
// a wide row can't make one FETCH gigabytes big.
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_CHUNK_ROWS = 10_000;

// Postgres' text is about as long as the Arrow values: a cheap estimate
function rowBytes(row: (string | null)[]): number {
    let bytes = 0;
    for (const value of row) bytes += value === null ? 1 : value.length + 4;
    return bytes;
}

class ChunkSizer {
    private widest = 0;
    private seen = false;
    private readonly maxRows: number;

    constructor(maxRows = MAX_CHUNK_ROWS) {
        this.maxRows = maxRows;
    }

    // Rows to FETCH next, at most `left`
    next(left: number): number {
        const rows = this.seen ? Math.floor(CHUNK_BYTES / Math.max(1, this.widest)) : 1;
        return Math.max(1, Math.min(rows, this.maxRows, left));
    }

    // Weighs a fetched chunk; returns its bytes
    weigh(rows: (string | null)[][]): number {
        this.seen = true;
        let total = 0;
        for (const row of rows) {
            const bytes = rowBytes(row);
            total += bytes;
            if (bytes > this.widest) this.widest = bytes;
        }
        return total;
    }
}

const tooManyRows = (max: number) =>
    new ApiError(
        'too_large',
        `The result has more than ${max.toLocaleString('en-US')} rows. Add a filter, or use an extract.`,
    );
const tooManyBytes = () =>
    new ApiError('too_large', 'The result is too large to send. Add a filter.');

// A live view query -> one Arrow IPC stream with its whole result. Rows come in chunks, and
// the limits are checked as they arrive, so a huge result is refused before it is in memory.
export async function runLive(
    pool: pg.Pool,
    sql: string,
    limits: LiveLimits,
    signal?: AbortSignal,
): Promise<Uint8Array> {
    return withReadOnly(pool, limits.timeoutMs, signal, async (client) => {
        await declare(client, sql);
        let fields: RawResult['fields'];
        const rows: (string | null)[][] = [];
        const sizer = new ChunkSizer();
        let textBytes = 0;
        for (;;) {
            const want = sizer.next(limits.maxRows + 1 - rows.length);
            const result = await fetchRows(client, want);
            fields = result.fields;
            textBytes += sizer.weigh(result.rows);
            for (const row of result.rows) rows.push(row);
            if (rows.length > limits.maxRows) throw tooManyRows(limits.maxRows);
            if (textBytes > limits.maxBytes) throw tooManyBytes();
            if (result.rows.length < want) break;
        }
        const builder = batchBuilder(
            fields.map((field) => ({ name: field.name, typeOid: field.dataTypeID })),
        );
        const table = new arrow.Table(builder.schema, [builder.batch(rows)]);
        const bytes = arrow.tableToIPC(table, 'stream');
        if (bytes.byteLength > limits.maxBytes) throw tooManyBytes();
        return bytes;
    });
}

export interface ExtractOptions {
    timeoutMs: number;
    // Rows at most: a sample when the person asked for one, else the server's cap
    maxRows: number;
    // Most rows in one FETCH and one batch
    chunkRows?: number;
}

// SELECT of every column, in table order, quoted from the catalog
export function extractSql(table: ResolvedTable, maxRows: number): string {
    const columns = table.columns.map((column) => quoteIdent(column.name)).join(', ');
    const from = `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`;
    return `SELECT ${columns || 'NULL AS "$none"'} FROM ${from} LIMIT ${Math.floor(maxRows)}`;
}

// What the Arrow writer writes, kept until taken: each batch's bytes go out (and are waited
// on) before the next FETCH, so a slow app slows the extract down instead of filling memory
class Collector extends arrow.AsyncByteQueue {
    private parts: Uint8Array[] = [];

    override write(value: Parameters<arrow.AsyncByteQueue['write']>[0]): void {
        const view = value as ArrayBufferView;
        if (view.byteLength > 0) {
            this.parts.push(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        }
    }

    take(): Uint8Array {
        const bytes = Buffer.concat(this.parts);
        this.parts = [];
        return bytes;
    }
}

export interface ExtractSink {
    // Called once, before any bytes, when the first chunk is in
    onSchema(): void;
    // Resolves when the bytes are handed on and there is room for more; rejects when the
    // app went away
    write(chunk: Uint8Array): Promise<void>;
}

// Streams a table as Arrow record batches. `onSchema` is called once, before any batch,
// when the first chunk is in: until then nothing has been sent, so an error can still
// become a normal error response.
export async function streamExtract(
    pool: pg.Pool,
    table: ResolvedTable,
    options: ExtractOptions,
    sink: ExtractSink,
    signal?: AbortSignal,
): Promise<number> {
    const sizer = new ChunkSizer(options.chunkRows);
    return withReadOnly(pool, options.timeoutMs, signal, async (client) => {
        await declare(client, extractSql(table, options.maxRows));
        const collector = new Collector();
        const writer = new arrow.RecordBatchStreamWriter();
        writer.reset(collector);
        let total = 0;
        let builder: ReturnType<typeof batchBuilder> | undefined;
        for (;;) {
            if (signal?.aborted) throw new ApiError('bad_request', 'The app stopped the extract');
            const want = sizer.next(Number.MAX_SAFE_INTEGER);
            const result = await fetchRows(client, want);
            sizer.weigh(result.rows);
            if (!builder) {
                builder = batchBuilder(
                    result.fields.map((field) => ({
                        name: field.name,
                        typeOid: field.dataTypeID,
                    })),
                );
                sink.onSchema();
            }
            // Always at least one batch, so an empty table still has its columns
            if (result.rows.length > 0 || total === 0) {
                writer.write(builder.batch(result.rows));
                await sink.write(collector.take());
            }
            total += result.rows.length;
            if (result.rows.length < want) break;
        }
        // The end-of-stream marker
        writer.finish();
        await sink.write(collector.take());
        return total;
    });
}
