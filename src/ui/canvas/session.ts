// The data session: the one DuckDB engine of this editor, opening files into it, and
// running the queries of the views. Kept out of the editor store on purpose: the engine
// and the loaded tables are not spec and are never saved or undone.
import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Row } from '../../compiler/index.ts';
import {
    createServerClient,
    loadServerTable,
    loadDataSource,
    parseTableRef,
    withServerSources,
    type DataFile,
    type PostgresLogin,
    type QueryEngine,
    type ServerAwareEngine,
    type ServerClient,
    type ServerConnection,
    type ServerEndpoint,
    type ServerMode,
    type ServerTable,
} from '../../data/index.ts';
import type { DataSource, Id } from '../../spec/index.ts';
import { rowsFromResult } from './rows.ts';

export interface DataSessionState {
    // 'loading' while a file or a database table is read into DuckDB
    status: 'idle' | 'loading' | 'error';
    // The file or table being opened, or the one that failed
    fileName?: string;
    error?: string;
    // The database the server is connected to (#32). Never the password or the token.
    server?: ServerConnection;
    // Why a live view ran on an extract instead, per data source
    liveNotices?: Record<Id, string>;
}

export interface OpenTableRequest {
    schema: string;
    table: string;
    mode: ServerMode;
    // Extract only: just the first rows
    limit?: number;
}

// Database tables through the server in server/ (#32). The endpoint (URL and token) and
// the connection live in this session's memory only: never in the workbook or a file.
export interface ServerSession {
    // Checks the token, connects to the database and lists its schemas
    connect(
        endpoint: ServerEndpoint,
        login: PostgresLogin,
    ): Promise<{ connection: ServerConnection; schemas: string[] }>;
    tables(schema: string): Promise<ServerTable[]>;
    // A table as a new data source. Resolves with null when it failed; the error is in state.
    open(request: OpenTableRequest): Promise<DataSource | null>;
    // Reads an extract again, keeping the user's edits. Null when it failed.
    refresh(dataSource: DataSource): Promise<DataSource | null>;
}

export interface DataSession {
    state: StoreApi<DataSessionState>;
    // Start DuckDB ahead of time, so the first file opens faster. Safe to call often.
    warmUp(): void;
    // Reads a file into DuckDB and returns its data source with the inferred fields.
    // Resolves with null when it failed; the error is in `state`.
    open(file: DataFile): Promise<DataSource | null>;
    // Runs a view query. Rejects with an AbortError when `signal` aborts.
    query(sql: string, signal?: AbortSignal): Promise<Row[]>;
    // Missing where no database can be connected (the read-only viewer)
    server?: ServerSession;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function createDataSession(startEngine: () => Promise<QueryEngine>): DataSession {
    const state = createStore<DataSessionState>()(() => ({ status: 'idle', liveNotices: {} }));
    let engine: Promise<ServerAwareEngine> | undefined;
    let client: ServerClient | undefined;
    // Rows asked for per extract, so Refresh takes the same sample
    const extractLimits = new Map<Id, number | undefined>();

    function setNotice(dataSourceId: Id, message: string | null) {
        const notices = { ...(state.getState().liveNotices ?? {}) };
        if (message === null) {
            if (!(dataSourceId in notices)) return;
            delete notices[dataSourceId];
        } else {
            if (notices[dataSourceId] === message) return;
            notices[dataSourceId] = message;
        }
        state.setState({ liveNotices: notices });
    }

    // One engine for the whole session, started the first time anything needs it. Queries
    // on a live database source go to the server; everything else runs in DuckDB.
    function getEngine(): Promise<ServerAwareEngine> {
        engine ??= startEngine()
            .then((local) => withServerSources(local, setNotice))
            .catch((error: unknown) => {
                // Let a later call try again
                engine = undefined;
                throw error;
            });
        return engine;
    }

    return {
        state,
        warmUp() {
            getEngine().catch((error: unknown) => console.error('Could not start DuckDB:', error));
        },
        async open(file) {
            state.setState({ status: 'loading', fileName: file.name, error: undefined });
            try {
                const dataSource = await loadDataSource(await getEngine(), file);
                state.setState({ status: 'idle' });
                return dataSource;
            } catch (error) {
                console.error(`Could not open ${file.name}:`, error);
                const message = error instanceof Error ? error.message : String(error);
                state.setState({ status: 'error', error: message });
                return null;
            }
        },
        async query(sql, signal) {
            const result = await (await getEngine()).run(sql, { signal, tag: 'view' });
            return rowsFromResult(result);
        },
        server: {
            async connect(endpoint, login) {
                const next = createServerClient(endpoint);
                await next.health();
                const connection = await next.connect(login);
                const schemas = await next.schemas(connection.id);
                // One database at a time: let go of the one before
                const previous = state.getState().server;
                if (client && previous) client.disconnect(previous.id).catch(() => {});
                client = next;
                state.setState({ server: connection });
                return { connection, schemas };
            },
            async tables(schema) {
                const connection = state.getState().server;
                if (!client || !connection) throw new Error('Connect to a database first');
                return client.tables(connection.id, schema);
            },
            async open(request) {
                const connection = state.getState().server;
                if (!client || !connection) throw new Error('Connect to a database first');
                state.setState({ status: 'loading', fileName: request.table, error: undefined });
                try {
                    const live = await getEngine();
                    const dataSource = await loadServerTable(live, {
                        client,
                        connection,
                        ...request,
                    });
                    live.unbindLive(dataSource.id);
                    setNotice(dataSource.id, null);
                    if (request.mode === 'live') {
                        live.bindLive({ client, connectionId: connection.id, dataSource });
                    } else {
                        extractLimits.set(dataSource.id, request.limit);
                    }
                    state.setState({ status: 'idle' });
                    return dataSource;
                } catch (error) {
                    console.error(`Could not open ${request.table}:`, messageOf(error));
                    state.setState({ status: 'error', error: messageOf(error) });
                    return null;
                }
            },
            async refresh(dataSource) {
                const connection = state.getState().server;
                if (dataSource.connection.kind !== 'server') return null;
                if (!client || !connection) {
                    state.setState({
                        status: 'error',
                        fileName: dataSource.name,
                        error: 'Connect to the database again to refresh this extract',
                    });
                    return null;
                }
                const { schema, table } = parseTableRef(dataSource.connection.table);
                state.setState({ status: 'loading', fileName: dataSource.name, error: undefined });
                try {
                    const refreshed = await loadServerTable(await getEngine(), {
                        client,
                        connection,
                        schema,
                        table,
                        mode: 'extract',
                        limit: extractLimits.get(dataSource.id),
                        existing: dataSource,
                    });
                    state.setState({ status: 'idle' });
                    return refreshed;
                } catch (error) {
                    console.error(`Could not refresh ${dataSource.name}:`, messageOf(error));
                    state.setState({ status: 'error', error: messageOf(error) });
                    return null;
                }
            },
        },
    };
}

export const DataSessionContext = createContext<DataSession | null>(null);

export function useDataSession(): DataSession {
    const session = useContext(DataSessionContext);
    if (!session) throw new Error('useDataSession needs a <DataSessionContext> above it');
    return session;
}

export function useDataSessionState<T>(selector: (state: DataSessionState) => T): T {
    return useStore(useDataSession().state, selector);
}
