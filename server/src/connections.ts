// Open database connections, in memory only. The password the person typed lives in the
// pg pool's config for as long as the server runs (or until the app disconnects), and is
// never written anywhere, logged or sent back. A password can also stay out of the app
// entirely: the operator pins one login in DM_PG_* (config.ts), and the server uses its
// password only for exactly that host, port, database and user. pg's own fallbacks
// (PGPASSWORD, ~/.pgpass) are switched off, so a server secret never goes to a host the
// app named.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';
import type { PinnedLogin } from './config.ts';
import { ApiError, connectError } from './errors.ts';

export type SslMode = 'disable' | 'prefer' | 'require' | 'verify-full';
export const SSL_MODES: readonly SslMode[] = ['disable', 'prefer', 'require', 'verify-full'];

export interface ConnectRequest {
    host: string;
    port: number;
    database: string;
    user: string;
    // Empty: the pinned login's password, when this is the pinned login, else none
    password?: string;
    sslMode: SslMode;
}

export interface Connection {
    id: string;
    // host:port, what the workbook stores as `server`
    server: string;
    database: string;
    user: string;
    pool: pg.Pool;
    // Strings that must never leave the server, for redact()
    secrets: string[];
}

// The bits of a connection the app may see
export interface ConnectionInfo {
    id: string;
    server: string;
    database: string;
    user: string;
}

export function infoOf(connection: Connection): ConnectionInfo {
    const { id, server, database, user } = connection;
    return { id, server, database, user };
}

// The modes mean what they mean in libpq. 'prefer' and 'require' encrypt but don't check
// the certificate (the person picks them knowingly; the dialog says so). 'verify-full'
// checks the certificate and the host name, against DM_PG_SSL_ROOT_CERT when set (a
// private CA), else Node's trusted CAs.
function sslOption(mode: SslMode): pg.PoolConfig['ssl'] {
    if (mode === 'disable') return false;
    if (mode === 'require' || mode === 'prefer') return { rejectUnauthorized: false };
    const caFile = process.env.DM_PG_SSL_ROOT_CERT;
    return caFile
        ? { rejectUnauthorized: true, ca: fs.readFileSync(caFile, 'utf8') }
        : { rejectUnauthorized: true };
}

// SELECT 1 when connecting: a database that never answers must not hold the request
const CHECK_TIMEOUT_MS = 10_000;

function makePool(
    request: ConnectRequest,
    password: string,
    ssl: pg.PoolConfig['ssl'],
    queryTimeoutMs: number,
): pg.Pool {
    const pool = new pg.Pool({
        host: request.host,
        port: request.port,
        database: request.database,
        user: request.user,
        // A function, never a missing value: without one pg reads PGPASSWORD and ~/.pgpass
        password: () => password,
        ssl,
        max: 4,
        idleTimeoutMillis: 60_000,
        connectionTimeoutMillis: 10_000,
        // statement_timeout stops a query in Postgres; this stops waiting on a peer that
        // never answers at all
        query_timeout: queryTimeoutMs,
        application_name: 'diagram-maker',
    });
    // An idle client that dies (database restart) must not crash the server
    pool.on('error', () => {});
    return pool;
}

async function check(pool: pg.Pool): Promise<void> {
    const client = await pool.connect();
    // A peer that hangs up mid-query emits 'error' on the client: without a listener that
    // would end the whole server. The listener stays on a broken client for good.
    let broken = false;
    const lost = () => {
        broken = true;
    };
    client.on('error', lost);
    try {
        await client.query({ text: 'SELECT 1', query_timeout: CHECK_TIMEOUT_MS } as pg.QueryConfig);
    } catch (error) {
        broken = true;
        throw error;
    } finally {
        if (!broken) client.off('error', lost);
        client.release(broken);
    }
}

export interface RegistryOptions {
    // Connections open at once
    max: number;
    pinned?: PinnedLogin;
    // Longest wait for any one query's answer, past its statement_timeout
    queryTimeoutMs: number;
    // A connection the app hasn't used for this long is closed
    idleMs: number;
}

export class ConnectionRegistry {
    private readonly connections = new Map<string, Connection>();
    private readonly lastUsed = new Map<string, number>();
    private readonly options: RegistryOptions;
    private readonly pinned: PinnedLogin | undefined;
    // Connects still in progress count against the limit too
    private opening = 0;
    private readonly sweeper: NodeJS.Timeout;

    constructor(options: RegistryOptions) {
        this.options = options;
        this.pinned = options.pinned;
        // The app has no reliable moment to disconnect (a closed tab), so idle ones expire
        this.sweeper = setInterval(
            () => this.closeIdle(),
            Math.min(60_000, options.idleMs),
        ).unref();
    }

    private closeIdle() {
        const now = Date.now();
        for (const [id, used] of this.lastUsed) {
            if (now - used > this.options.idleMs) void this.close(id);
        }
    }

    // The pinned password, only for the exact login it was pinned for
    private pinnedPassword(request: ConnectRequest): string | undefined {
        const pinned = this.pinned;
        if (!pinned) return undefined;
        const same =
            pinned.host === request.host &&
            pinned.port === request.port &&
            pinned.database === request.database &&
            pinned.user === request.user;
        return same ? pinned.password : undefined;
    }

    async open(request: ConnectRequest): Promise<Connection> {
        if (this.connections.size + this.opening >= this.options.max) {
            throw new ApiError('bad_request', 'Too many open connections: disconnect one first');
        }
        this.opening++;
        try {
            return await this.connect(request);
        } finally {
            this.opening--;
        }
    }

    private async connect(request: ConnectRequest): Promise<Connection> {
        const server = `${request.host}:${request.port}`;
        const pinnedPassword =
            request.password === undefined ? this.pinnedPassword(request) : undefined;
        const password = request.password ?? pinnedPassword ?? '';
        // The pinned password only travels with the SSL mode the operator set for it
        const sslMode = pinnedPassword !== undefined ? this.pinned!.sslMode : request.sslMode;
        const secrets = [password, this.pinned?.password ?? ''].filter(Boolean);
        const { queryTimeoutMs } = this.options;

        let pool = makePool(request, password, sslOption(sslMode), queryTimeoutMs);
        try {
            await check(pool);
        } catch (error) {
            await pool.end().catch(() => {});
            // 'prefer' tries SSL first, then a plain connection, like libpq
            const noSsl = /does not support SSL/i.test(String((error as Error)?.message));
            if (sslMode !== 'prefer' || !noSsl) throw connectError(error, server);
            pool = makePool(request, password, false, queryTimeoutMs);
            try {
                await check(pool);
            } catch (retryError) {
                await pool.end().catch(() => {});
                throw connectError(retryError, server);
            }
        }

        const connection: Connection = {
            id: randomUUID(),
            server,
            database: request.database,
            user: request.user,
            pool,
            secrets,
        };
        this.connections.set(connection.id, connection);
        this.lastUsed.set(connection.id, Date.now());
        return connection;
    }

    get(id: string): Connection {
        const connection = this.connections.get(id);
        if (!connection) {
            throw new ApiError('not_found', 'This connection is closed. Connect again.');
        }
        this.lastUsed.set(id, Date.now());
        return connection;
    }

    async close(id: string): Promise<void> {
        const connection = this.connections.get(id);
        if (!connection) return;
        this.connections.delete(id);
        this.lastUsed.delete(id);
        await connection.pool.end().catch(() => {});
    }

    async closeAll(): Promise<void> {
        clearInterval(this.sweeper);
        await Promise.all([...this.connections.keys()].map((id) => this.close(id)));
    }
}
