// Server settings, from environment variables. Everything has a safe default: bound to
// 127.0.0.1, a fresh random token on every start, and only the app's dev and preview
// origins allowed. See server/README.md for the full list.
import { randomBytes } from 'node:crypto';
import { SSL_MODES, type SslMode } from './connections.ts';

// One login the operator sets up in the environment, so its password never goes through
// the browser. Its password is only ever sent to exactly this host, port, database and user.
export interface PinnedLogin {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    // DM_PG_SSLMODE; the dialog's choice never applies to the pinned password
    sslMode: SslMode;
}

export interface ServerConfig {
    // Address to bind. 127.0.0.1 unless DM_SERVER_HOST says otherwise.
    host: string;
    port: number;
    // Every /api request must send `Authorization: Bearer <token>`
    token: string;
    // Origins the browser may call from (exact match, like http://localhost:5173)
    allowedOrigins: string[];
    // Host headers we answer to, against DNS rebinding. Filled in from host and port.
    allowedHosts: string[];
    // statement_timeout for live queries and for each extract FETCH, in ms
    statementTimeoutMs: number;
    extractTimeoutMs: number;
    // A live result with more rows or bytes than this is refused, never cut short
    liveMaxRows: number;
    liveMaxBytes: number;
    // An extract stops at this many rows
    extractMaxRows: number;
    // Largest JSON body we read
    maxBodyBytes: number;
    // Connections kept open at once (each is a small pool)
    maxConnections: number;
    // A connection unused for this long is closed
    connectionIdleMs: number;
    // DM_PG_HOST, DM_PG_PORT, DM_PG_DATABASE, DM_PG_USER and DM_PG_PASSWORD
    pinned?: PinnedLogin;
}

export const DEFAULT_ORIGINS = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
];

function int(value: string | undefined, fallback: number, min = 1): number {
    if (value === undefined || value.trim() === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min) throw new Error(`Expected a whole number, got "${value}"`);
    return n;
}

function list(value: string | undefined): string[] | undefined {
    if (value === undefined || value.trim() === '') return undefined;
    return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

// A random 256-bit token, new on every start
export function newToken(): string {
    return randomBytes(32).toString('base64url');
}

export function hostsFor(host: string, port: number): string[] {
    const names = new Set(['127.0.0.1', 'localhost', '[::1]', host]);
    return [...names].map((name) => `${name}:${port}`);
}

function pinnedLogin(env: NodeJS.ProcessEnv): PinnedLogin | undefined {
    const password = env.DM_PG_PASSWORD;
    if (!password) return undefined;
    const host = env.DM_PG_HOST?.trim();
    const database = env.DM_PG_DATABASE?.trim();
    const user = env.DM_PG_USER?.trim();
    if (!host || !database || !user) {
        throw new Error('DM_PG_PASSWORD needs DM_PG_HOST, DM_PG_DATABASE and DM_PG_USER too');
    }
    const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
    const sslMode = (env.DM_PG_SSLMODE?.trim() || (loopback ? 'prefer' : 'verify-full')) as SslMode;
    if (!SSL_MODES.includes(sslMode)) {
        throw new Error(`DM_PG_SSLMODE must be one of ${SSL_MODES.join(', ')}`);
    }
    return { host, port: int(env.DM_PG_PORT, 5432), database, user, password, sslMode };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
    const host = env.DM_SERVER_HOST?.trim() || '127.0.0.1';
    const port = int(env.DM_SERVER_PORT, 8787, 0);
    const token = env.DM_SERVER_TOKEN?.trim() || newToken();
    if (token.length < 16) throw new Error('DM_SERVER_TOKEN must be at least 16 characters');
    return {
        host,
        port,
        token,
        allowedOrigins: list(env.DM_ALLOWED_ORIGINS) ?? DEFAULT_ORIGINS,
        allowedHosts: list(env.DM_ALLOWED_HOSTS) ?? hostsFor(host, port),
        statementTimeoutMs: int(env.DM_STATEMENT_TIMEOUT_MS, 15_000),
        extractTimeoutMs: int(env.DM_EXTRACT_TIMEOUT_MS, 120_000),
        liveMaxRows: int(env.DM_LIVE_MAX_ROWS, 100_000),
        liveMaxBytes: int(env.DM_LIVE_MAX_BYTES, 64 * 1024 * 1024),
        extractMaxRows: int(env.DM_EXTRACT_MAX_ROWS, 5_000_000),
        maxBodyBytes: int(env.DM_MAX_BODY_BYTES, 1024 * 1024),
        maxConnections: int(env.DM_MAX_CONNECTIONS, 8),
        connectionIdleMs: int(env.DM_CONNECTION_IDLE_MS, 30 * 60_000),
        pinned: pinnedLogin(env),
    };
}
