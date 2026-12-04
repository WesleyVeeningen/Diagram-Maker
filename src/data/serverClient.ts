// Talking to the small database server in server/ (#32). The server URL and its token live
// in memory only, for this tab: never in the workbook, a saved file or a viewer link. The
// database password goes to the server once, when connecting, and never comes back.
import * as arrow from 'apache-arrow';
import { abortError, sqlTypeOfArrow, type QueryResult } from './engine.ts';

export interface ServerEndpoint {
    // Like http://127.0.0.1:8787
    url: string;
    // The token the server printed when it started
    token: string;
}

export type SslMode = 'disable' | 'prefer' | 'require' | 'verify-full';

export interface PostgresLogin {
    host: string;
    port: number;
    database: string;
    user: string;
    // Empty: no password, or the one the server has pinned for exactly this login
    password?: string;
    sslMode: SslMode;
}

export interface ServerConnection {
    id: string;
    // host:port
    server: string;
    database: string;
    user: string;
}

export interface ServerTable {
    name: string;
    kind: 'table' | 'view';
}

// What a live query reads: the data source view as columns of one table
export interface LiveSourceRef {
    view: string;
    schema: string;
    table: string;
    columns: { id: string; column: string }[];
}

export type ServerErrorCode =
    | 'bad_request'
    | 'unauthorized'
    | 'forbidden_origin'
    | 'not_found'
    | 'connect_failed'
    | 'refused'
    | 'unsupported'
    | 'timeout'
    | 'too_large'
    | 'query_failed'
    | 'internal'
    // The server could not be reached at all
    | 'unreachable';

export class ServerError extends Error {
    readonly code: ServerErrorCode;
    readonly status: number;

    constructor(code: ServerErrorCode, message: string, status = 0) {
        super(message);
        this.name = 'ServerError';
        this.code = code;
        this.status = status;
    }
}

export interface ServerClient {
    readonly url: string;
    health(): Promise<void>;
    connect(login: PostgresLogin): Promise<ServerConnection>;
    disconnect(connectionId: string): Promise<void>;
    schemas(connectionId: string): Promise<string[]>;
    tables(connectionId: string, schema: string): Promise<ServerTable[]>;
    // The table, or its first `limit` rows, as an Arrow IPC stream
    extract(
        connectionId: string,
        request: { schema: string; table: string; limit?: number },
        signal?: AbortSignal,
    ): Promise<Uint8Array>;
    query(
        connectionId: string,
        request: { sql: string; source: LiveSourceRef },
        signal?: AbortSignal,
    ): Promise<QueryResult>;
}

// "http://127.0.0.1:8787/" -> "http://127.0.0.1:8787". Only http(s), no credentials in it.
// This machine: plain http is fine, nothing crosses the network
function isLoopback(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

export function normalizeServerUrl(text: string): string {
    let url: URL;
    try {
        url = new URL(text.trim());
    } catch {
        throw new ServerError('bad_request', 'The server address is not a URL');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new ServerError('bad_request', 'The server address must start with http://');
    }
    if (url.username || url.password) {
        throw new ServerError('bad_request', 'Leave the user name and password out of the address');
    }
    // The token and the database password travel in these requests
    if (url.protocol === 'http:' && !isLoopback(url.hostname)) {
        throw new ServerError(
            'bad_request',
            'Use https:// for a server on another machine; http:// is only for this one',
        );
    }
    return url.origin;
}

export function createServerClient(
    endpoint: ServerEndpoint,
    fetchImpl: typeof fetch = (...args) => fetch(...args),
): ServerClient {
    const base = normalizeServerUrl(endpoint.url);

    async function request(
        method: string,
        path: string,
        body?: unknown,
        signal?: AbortSignal,
    ): Promise<Response> {
        let response: Response;
        try {
            response = await fetchImpl(base + path, {
                method,
                headers: {
                    Authorization: `Bearer ${endpoint.token}`,
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal,
                // Never send cookies, never follow a redirect somewhere else with the token
                credentials: 'omit',
                redirect: 'error',
            });
        } catch {
            if (signal?.aborted) throw abortError();
            throw new ServerError(
                'unreachable',
                `Could not reach the server at ${base}. Is it running?`,
            );
        }
        if (response.ok) return response;
        let code: ServerErrorCode = 'internal';
        let message = `The server answered ${response.status}`;
        try {
            const payload = (await response.json()) as {
                error?: { code?: ServerErrorCode; message?: string };
            };
            if (payload.error?.code) code = payload.error.code;
            if (payload.error?.message) message = payload.error.message;
        } catch {
            // Not our server, or a proxy page: keep the status
        }
        throw new ServerError(code, message, response.status);
    }

    const json = async <T>(response: Response) => (await response.json()) as T;
    const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());
    const connectionPath = (id: string) => `/api/connections/${encodeURIComponent(id)}`;

    return {
        url: base,
        async health() {
            await request('GET', '/api/health');
        },
        async connect(login) {
            return json<ServerConnection>(await request('POST', '/api/connections', login));
        },
        async disconnect(connectionId) {
            await request('DELETE', connectionPath(connectionId));
        },
        async schemas(connectionId) {
            const result = await json<{ schemas: string[] }>(
                await request('GET', `${connectionPath(connectionId)}/schemas`),
            );
            return result.schemas;
        },
        async tables(connectionId, schema) {
            const query = new URLSearchParams({ schema });
            const result = await json<{ tables: ServerTable[] }>(
                await request('GET', `${connectionPath(connectionId)}/tables?${query}`),
            );
            return result.tables;
        },
        async extract(connectionId, body, signal) {
            return bytes(
                await request('POST', `${connectionPath(connectionId)}/extract`, body, signal),
            );
        },
        async query(connectionId, body, signal) {
            const start = performance.now();
            const ipc = await bytes(
                await request('POST', `${connectionPath(connectionId)}/query`, body, signal),
            );
            const table = arrow.tableFromIPC(ipc);
            // The same shape DuckDB gives, so the canvas pipeline doesn't know the difference
            return {
                columns: table.schema.fields.map((field) => ({
                    name: field.name,
                    sqlType: sqlTypeOfArrow(field.type),
                })),
                rowCount: table.numRows,
                arrow: table,
                elapsedMs: performance.now() - start,
            };
        },
    };
}
