// Database tables as data sources (#32), through the server in server/.
//
// Extract: the server streams the table (or its first rows) as Arrow. It becomes table
// ds_<id> in DuckDB-WASM, exactly like a loaded file, so every feature works unchanged.
//
// Live: the table stays in the database. withServerSources() wraps the DuckDB engine: a
// query that reads a live source's view goes to the server, which translates the
// documented subset to Postgres and runs it read-only. A view outside that subset runs on
// an extract instead, and the app is told why.
import type { DataSource, Id } from '../spec/index.ts';
import { abortError, type QueryEngine } from './engine.ts';
import { prettyName } from './infer.ts';
import { dataSourceFromTable, idFromFileName, refreshView } from './load.ts';
import {
    ServerError,
    type LiveSourceRef,
    type ServerClient,
    type ServerConnection,
} from './serverClient.ts';
import { tableName, viewName } from './sql.ts';

export type ServerMode = 'live' | 'extract';

// Rows a live source reads once, to know its columns and their types
export const LIVE_SAMPLE_ROWS = 100;

// The workbook keeps one string for the table: "schema.table". Split at the first dot.
export function tableRef(schema: string, table: string): string {
    return `${schema}.${table}`;
}

export function parseTableRef(ref: string): { schema: string; table: string } {
    const dot = ref.indexOf('.');
    if (dot <= 0 || dot === ref.length - 1) return { schema: 'public', table: ref };
    return { schema: ref.slice(0, dot), table: ref.slice(dot + 1) };
}

export interface ServerTableRequest {
    client: ServerClient;
    connection: ServerConnection;
    schema: string;
    table: string;
    mode: ServerMode;
    // Extract only: just the first rows (a sample)
    limit?: number;
    // On a refresh: the data source to keep the user's edits from
    existing?: DataSource;
}

// Replace table ds_<id> with an Arrow stream from the server
async function insertExtract(engine: QueryEngine, id: Id, ipc: Uint8Array): Promise<void> {
    await engine.run(`DROP VIEW IF EXISTS ${viewName(id)}`);
    await engine.run(`DROP TABLE IF EXISTS ${tableName(id)}`);
    await engine.insertArrow(`ds_${id}`, ipc);
}

/**
 * A database table -> a data source. Extract mode leaves the data in DuckDB, like a file.
 * Live mode reads a few rows to learn the columns, then removes them again, so nothing can
 * quietly run on a sample: bind it to the engine with bindLive().
 */
export async function loadServerTable(
    engine: QueryEngine,
    request: ServerTableRequest,
): Promise<DataSource> {
    const { client, connection, schema, table, mode, existing } = request;
    const id = existing?.id ?? idFromFileName(table);
    const ipc = await client.extract(connection.id, {
        schema,
        table,
        limit: mode === 'live' ? LIVE_SAMPLE_ROWS : request.limit,
    });
    await insertExtract(engine, id, ipc);
    const dataSource = await dataSourceFromTable(engine, {
        id,
        name: existing?.name ?? prettyName(idFromFileName(table)),
        // Only a reference: host:port, database, table and mode. Never a user or password.
        connection: {
            kind: 'server',
            server: connection.server,
            database: connection.database,
            table: tableRef(schema, table),
            mode,
        },
        existing,
        // Live queries see the database's types, so the fields must have them too
        inferText: mode === 'extract',
    });
    if (mode === 'live') {
        await engine.run(`DROP VIEW IF EXISTS ${viewName(id)}`);
        await engine.run(`DROP TABLE IF EXISTS ${tableName(id)}`);
    }
    return dataSource;
}

// What a live query reads, from the data source's column fields
export function liveSourceRef(dataSource: DataSource): LiveSourceRef {
    if (dataSource.connection.kind !== 'server') {
        throw new Error(`${dataSource.name} is not a database source`);
    }
    const { schema, table } = parseTableRef(dataSource.connection.table);
    return {
        view: `dsv_${dataSource.id}`,
        schema,
        table,
        columns: dataSource.fields.flatMap((field) =>
            field.source === 'column' ? [{ id: field.id, column: field.column }] : [],
        ),
    };
}

export interface LiveBinding {
    client: ServerClient;
    connectionId: string;
    dataSource: DataSource;
}

export interface ServerAwareEngine extends QueryEngine {
    // Send queries on this data source's view to the server from now on
    bindLive(binding: LiveBinding): void;
    unbindLive(dataSourceId: Id): void;
}

// Why a live view ran on an extract, or null once a live query worked again
export type LiveNotice = (dataSourceId: Id, message: string | null) => void;

interface LiveEntry {
    binding: LiveBinding;
    ref: LiveSourceRef;
    // How the compiler writes the view in SQL: "dsv_<id>"
    quotedView: string;
    // The fallback extract, loaded the first time a view needs it
    extract?: Promise<void>;
}

/** Wraps the DuckDB engine so queries on live database sources go to the server. */
export function withServerSources(local: QueryEngine, notice?: LiveNotice): ServerAwareEngine {
    const live = new Map<Id, LiveEntry>();

    function entryFor(sql: string): LiveEntry | undefined {
        for (const entry of live.values()) if (sql.includes(entry.quotedView)) return entry;
        return undefined;
    }

    function ensureExtract(entry: LiveEntry): Promise<void> {
        const { client, connectionId, dataSource } = entry.binding;
        entry.extract ??= (async () => {
            const ipc = await client.extract(connectionId, {
                schema: entry.ref.schema,
                table: entry.ref.table,
            });
            await insertExtract(local, dataSource.id, ipc);
            await refreshView(local, dataSource);
        })().catch((error: unknown) => {
            // Let the next view try again
            entry.extract = undefined;
            throw error;
        });
        return entry.extract;
    }

    return {
        async run(sql, opts = {}) {
            const entry = entryFor(sql);
            if (!entry) return local.run(sql, opts);
            const id = entry.binding.dataSource.id;
            try {
                const result = await entry.binding.client.query(
                    entry.binding.connectionId,
                    { sql, source: entry.ref },
                    opts.signal,
                );
                notice?.(id, null);
                return result;
            } catch (error) {
                // Only 'unsupported' falls back. A refused or failed query is an error.
                if (!(error instanceof ServerError) || error.code !== 'unsupported') throw error;
                notice?.(
                    id,
                    `Live mode can't run this view on the database yet: ${error.message}. ` +
                        'It ran on an extract of the table instead.',
                );
            }
            await ensureExtract(entry);
            if (opts.signal?.aborted) throw abortError();
            return local.run(sql, opts);
        },
        bindLive(binding) {
            const ref = liveSourceRef(binding.dataSource);
            live.set(binding.dataSource.id, {
                binding,
                ref,
                quotedView: viewName(binding.dataSource.id),
            });
        },
        unbindLive(dataSourceId) {
            live.delete(dataSourceId);
        },
        registerFile: (name, data) => local.registerFile(name, data),
        dropFile: (name) => local.dropFile(name),
        copyFileToBuffer: (name) => local.copyFileToBuffer(name),
        insertArrow: (table, ipc) => local.insertArrow(table, ipc),
        close: () => local.close(),
    };
}
