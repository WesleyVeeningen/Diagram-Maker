// The HTTP API, on node:http only. Every request goes through the same gate, in order:
//   1. Host header on the allow-list (stops DNS rebinding)
//   2. Origin, when the browser sends one, on the allow-list (stops other sites)
//   3. CORS preflight answered for allowed origins only
//   4. `Authorization: Bearer <token>` matches this start's token (constant-time compare)
//   5. JSON bodies: application/json only, and at most maxBodyBytes
// Responses never carry connection details beyond host:port, database and user.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import {
    functionNames,
    listSchemas,
    listTables,
    resolveTable,
    type ResolvedTable,
} from './catalog.ts';
import type { ServerConfig } from './config.ts';
import {
    ConnectionRegistry,
    infoOf,
    SSL_MODES,
    type ConnectRequest,
    type SslMode,
} from './connections.ts';
import { translate } from './dialect.ts';
import { ApiError, queryError, redact } from './errors.ts';
import { runLive, streamExtract, type ExtractSink } from './run.ts';
import { fitsIdentifier, quoteIdent } from './sql.ts';

const ARROW_TYPE = 'application/vnd.apache.arrow.stream';

type Body = Record<string, unknown>;

interface Request {
    method: string;
    path: string[];
    query: URLSearchParams;
    raw: http.IncomingMessage;
    res: http.ServerResponse;
    // Aborts when the app closes the request (a newer view replaced it)
    signal: AbortSignal;
    body(): Promise<Body>;
}

function digest(value: string): Buffer {
    return createHash('sha256').update(value).digest();
}

// Constant time, whatever the lengths: compare digests
export function tokenMatches(expected: string, header: string | undefined): boolean {
    const match = /^Bearer (\S+)$/.exec(header ?? '');
    if (!match) return false;
    return timingSafeEqual(digest(expected), digest(match[1]!));
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
    const text = JSON.stringify(value);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
}

function sendError(res: http.ServerResponse, error: ApiError) {
    if (res.headersSent) {
        // Mid-stream: the only honest thing left is to cut the response
        res.destroy(error);
        return;
    }
    sendJson(res, error.status, { error: { code: error.code, message: error.message } });
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Body> {
    return new Promise((resolve, reject) => {
        const type = req.headers['content-type'] ?? '';
        // Also keeps out HTML form posts, which can't send JSON without a preflight
        if (!/^application\/json\b/i.test(type)) {
            reject(new ApiError('bad_request', 'Send the request as application/json'));
            req.resume();
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        // Over the limit: keep reading but stop keeping it, then answer 413. Memory stays
        // bounded, and Node's requestTimeout ends a body that never stops.
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size <= limit) chunks.push(chunk);
        });
        req.on('end', () => {
            if (size > limit) {
                reject(new ApiError('too_large', 'The request is too large'));
                return;
            }
            try {
                const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                    throw new Error('not an object');
                }
                resolve(value as Body);
            } catch {
                reject(new ApiError('bad_request', 'The request body is not a JSON object'));
            }
        });
        req.on('error', () => reject(new ApiError('bad_request', 'The request was cut off')));
    });
}

// --- Validation of what the app sends ---

function text(body: Body, key: string, max = 255): string {
    const value = body[key];
    if (typeof value !== 'string' || value.length === 0 || value.length > max) {
        throw new ApiError('bad_request', `"${key}" must be text of 1 to ${max} characters`);
    }
    if (value.includes('\0')) throw new ApiError('bad_request', `"${key}" has a NUL character`);
    return value;
}

function optionalText(body: Body, key: string, max = 1024): string | undefined {
    const value = body[key];
    if (value === undefined || value === null || value === '') return undefined;
    return text(body, key, max);
}

function integer(body: Body, key: string, min: number, max: number): number {
    const value = body[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new ApiError('bad_request', `"${key}" must be a whole number from ${min} to ${max}`);
    }
    return value;
}

function connectRequest(body: Body): ConnectRequest {
    const host = text(body, 'host');
    if (/[\s/@]/.test(host)) throw new ApiError('bad_request', '"host" must be a host name or IP');
    const sslMode = body.sslMode ?? 'prefer';
    if (typeof sslMode !== 'string' || !SSL_MODES.includes(sslMode as SslMode)) {
        throw new ApiError('bad_request', `"sslMode" must be one of ${SSL_MODES.join(', ')}`);
    }
    return {
        host,
        port: body.port === undefined ? 5432 : integer(body, 'port', 1, 65535),
        database: text(body, 'database', 63),
        user: text(body, 'user', 63),
        password: optionalText(body, 'password'),
        sslMode: sslMode as SslMode,
    };
}

interface LiveSource {
    view: string;
    schema: string;
    table: string;
    columns: { id: string; column: string }[];
}

function liveSource(body: Body): LiveSource {
    const source = body.source;
    if (typeof source !== 'object' || source === null) {
        throw new ApiError('bad_request', '"source" is missing');
    }
    const s = source as Body;
    const view = text(s, 'view', 63);
    if (!view.startsWith('dsv_') || !fitsIdentifier(view)) {
        throw new ApiError('bad_request', '"view" must be the data source view dsv_<id>');
    }
    const columns = s.columns;
    if (!Array.isArray(columns) || columns.length > 2000) {
        throw new ApiError('bad_request', '"columns" must be a list');
    }
    return {
        view,
        schema: text(s, 'schema', 63),
        table: text(s, 'table', 63),
        columns: columns.map((entry) => {
            if (typeof entry !== 'object' || entry === null) {
                throw new ApiError('bad_request', 'Every column needs an id and a column');
            }
            return {
                id: text(entry as Body, 'id', 255),
                column: text(entry as Body, 'column', 63),
            };
        }),
    };
}

// The data source view as a CTE: the columns the workbook uses, by field id, from the
// table found in the catalog. Every name is checked there first and then quoted.
export function viewCte(source: LiveSource, table: ResolvedTable): string {
    const byName = new Map(table.columns.map((column) => [column.name, column]));
    const ids = new Set<string>();
    const select = source.columns.map(({ id, column }) => {
        const info = byName.get(column);
        if (!info) {
            throw new ApiError('query_failed', `The table has no column "${column}" any more`);
        }
        // Postgres cuts names at 63 bytes; two long ids could then collide
        if (!fitsIdentifier(id)) {
            throw new ApiError('unsupported', `The field id "${id}" is too long for live mode`);
        }
        if (ids.has(id)) throw new ApiError('bad_request', `The field id "${id}" is used twice`);
        ids.add(id);
        // Text compares by code point, like DuckDB, whatever the database's collation is
        const value = info.collatable ? `${quoteIdent(column)} COLLATE "C"` : quoteIdent(column);
        return `${value} AS ${quoteIdent(id)}`;
    });
    const list = select.length > 0 ? select.join(', ') : 'NULL AS "$none"';
    const from = `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`;
    return `${quoteIdent(source.view)} AS (SELECT ${list} FROM ${from})`;
}

// Writes extract bytes to the response, waiting for 'drain' when its buffer is full. Rejects
// once the app has gone, so the extract stops reading from Postgres.
// An app that stops reading for this long has gone, as far as the extract is concerned: its
// Postgres connection goes back to the pool
const STALLED_MS = 30_000;

function responseSink(res: http.ServerResponse): ExtractSink {
    const gone = () => new ApiError('bad_request', 'The app stopped the extract');
    return {
        onSchema() {
            res.writeHead(200, { 'Content-Type': ARROW_TYPE });
        },
        write(chunk) {
            if (res.destroyed || res.writableEnded) return Promise.reject(gone());
            if (chunk.byteLength === 0 || res.write(chunk)) return Promise.resolve();
            return new Promise<void>((resolve, reject) => {
                const done = (error?: Error) => {
                    clearTimeout(timer);
                    res.off('drain', onDrain);
                    res.off('close', onClose);
                    if (error) reject(error);
                    else resolve();
                };
                const onDrain = () => done();
                const onClose = () => done(gone());
                const timer = setTimeout(() => {
                    done(gone());
                    res.destroy();
                }, STALLED_MS);
                res.on('drain', onDrain);
                res.on('close', onClose);
            });
        },
    };
}

// The path for the log: connection ids are capabilities, so they stay out of it
function logPath(pathname: string): string {
    return pathname.replace(/^\/api\/connections\/[^/]+/, '/api/connections/:id');
}

export interface App {
    server: http.Server;
    registry: ConnectionRegistry;
    close(): Promise<void>;
}

export function createApp(config: ServerConfig): App {
    const registry = new ConnectionRegistry({
        max: config.maxConnections,
        pinned: config.pinned,
        // The longest legitimate wait is one extract FETCH, bounded by its statement_timeout
        queryTimeoutMs: Math.max(config.statementTimeoutMs, config.extractTimeoutMs) + 30_000,
        idleMs: config.connectionIdleMs,
    });

    async function route(req: Request): Promise<void> {
        const [api, resource, id, action, ...rest] = req.path;
        if (api !== 'api' || rest.length > 0) throw new ApiError('not_found', 'No such endpoint');

        if (resource === 'health' && !id && req.method === 'GET') {
            sendJson(req.res, 200, { ok: true });
            return;
        }
        if (resource !== 'connections') throw new ApiError('not_found', 'No such endpoint');

        if (!id) {
            if (req.method !== 'POST') throw new ApiError('not_found', 'No such endpoint');
            const connection = await registry.open(connectRequest(await req.body()));
            sendJson(req.res, 201, infoOf(connection));
            return;
        }

        if (!action && req.method === 'DELETE') {
            await registry.close(id);
            req.res.writeHead(204).end();
            return;
        }

        const connection = registry.get(id);
        const { pool, secrets } = connection;
        try {
            if (action === 'schemas' && req.method === 'GET') {
                sendJson(req.res, 200, { schemas: await listSchemas(pool) });
                return;
            }
            if (action === 'tables' && req.method === 'GET') {
                const schema = req.query.get('schema') ?? '';
                if (!schema) throw new ApiError('bad_request', 'Pick a schema');
                sendJson(req.res, 200, { tables: await listTables(pool, schema) });
                return;
            }
            if (action === 'extract' && req.method === 'POST') {
                const body = await req.body();
                const table = await resolveTable(
                    pool,
                    text(body, 'schema', 63),
                    text(body, 'table', 63),
                );
                const limit =
                    body.limit === undefined || body.limit === null
                        ? config.extractMaxRows
                        : Math.min(
                              integer(body, 'limit', 1, Number.MAX_SAFE_INTEGER),
                              config.extractMaxRows,
                          );
                const { res } = req;
                await streamExtract(
                    pool,
                    table,
                    { timeoutMs: config.extractTimeoutMs, maxRows: limit },
                    responseSink(res),
                    req.signal,
                );
                res.end();
                return;
            }
            if (action === 'query' && req.method === 'POST') {
                const body = await req.body();
                const sql = text(body, 'sql', 100_000);
                const source = liveSource(body);
                const translated = translate(sql, source.view);
                if (!translated.ok) throw new ApiError(translated.code, translated.reason);
                // `t.f` runs f(t) when t has no column f: no name after a '.' may be a function
                const calls = await functionNames(pool, translated.fields);
                if (calls.length > 0) {
                    throw new ApiError(
                        'unsupported',
                        `"${calls[0]}" is the name of a function, which live mode can't tell from a column`,
                    );
                }
                const table = await resolveTable(pool, source.schema, source.table);
                const cte = viewCte(source, table);
                const statement = translated.startsWithWith
                    ? `WITH ${cte}, ${translated.sql.replace(/^with\s+/i, '')}`
                    : `WITH ${cte} ${translated.sql}`;
                const bytes = await runLive(
                    pool,
                    statement,
                    {
                        timeoutMs: config.statementTimeoutMs,
                        maxRows: config.liveMaxRows,
                        maxBytes: config.liveMaxBytes,
                    },
                    req.signal,
                );
                req.res.writeHead(200, {
                    'Content-Type': ARROW_TYPE,
                    'Content-Length': bytes.byteLength,
                });
                req.res.end(bytes);
                return;
            }
        } catch (error) {
            throw queryError(error, secrets);
        }
        throw new ApiError('not_found', 'No such endpoint');
    }

    function corsHeaders(res: http.ServerResponse, origin: string) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }

    // Every request, start to end. Nothing in here may throw: an exception would end the
    // whole server, so anything unexpected becomes a 500.
    function handle(raw: http.IncomingMessage, res: http.ServerResponse) {
        const started = performance.now();
        let logged = '-';
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        // One line per request: method, path and status. Never bodies, headers, queries or
        // connection ids.
        res.on('finish', () => {
            const ms = Math.round(performance.now() - started);
            console.log(`${raw.method} ${logged} ${res.statusCode} ${ms}ms`);
        });

        const host = raw.headers.host ?? '';
        if (!config.allowedHosts.includes(host)) {
            sendError(res, new ApiError('forbidden_origin', 'This host name is not allowed'));
            return;
        }
        const origin = raw.headers.origin;
        if (origin !== undefined) {
            if (!config.allowedOrigins.includes(origin)) {
                sendError(res, new ApiError('forbidden_origin', 'This origin is not allowed'));
                return;
            }
            corsHeaders(res, origin);
        }

        if (raw.method === 'OPTIONS') {
            if (origin === undefined) {
                sendError(res, new ApiError('bad_request', 'A preflight needs an Origin'));
                return;
            }
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE');
            res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
            res.setHeader('Access-Control-Max-Age', '600');
            // Chrome asks before a public page may call a server on this machine
            if (raw.headers['access-control-request-private-network'] === 'true') {
                res.setHeader('Access-Control-Allow-Private-Network', 'true');
            }
            res.writeHead(204).end();
            return;
        }

        if (!tokenMatches(config.token, raw.headers.authorization)) {
            sendError(res, new ApiError('unauthorized', 'The server token is missing or wrong'));
            return;
        }

        // Only origin-form targets ("/api/..."): not "//host/...", "*" or a full URL
        const target = raw.url ?? '';
        let url: URL;
        let path: string[];
        try {
            if (!target.startsWith('/') || target.startsWith('//')) throw new Error('target');
            url = new URL(target, 'http://localhost');
            path = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
        } catch {
            sendError(res, new ApiError('bad_request', 'The address is not valid'));
            return;
        }
        logged = logPath(url.pathname);

        const controller = new AbortController();
        res.on('close', () => {
            if (!res.writableFinished) controller.abort();
        });
        const request: Request = {
            method: raw.method ?? 'GET',
            path,
            query: url.searchParams,
            raw,
            res,
            signal: controller.signal,
            body: () => readBody(raw, config.maxBodyBytes),
        };
        route(request).then(
            () => {
                // A streamed extract ends here; everything else has ended already
                if (!res.writableEnded && !res.destroyed) res.end();
            },
            (error: unknown) => fail(res, error),
        );
    }

    function fail(res: http.ServerResponse, error: unknown) {
        const apiError =
            error instanceof ApiError
                ? error
                : new ApiError('internal', 'Something went wrong on the server');
        if (apiError.code === 'internal') {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`internal error: ${redact(message, [config.token])}`);
        }
        try {
            sendError(res, apiError);
        } catch {
            res.destroy();
        }
    }

    const server = http.createServer((raw, res) => {
        try {
            handle(raw, res);
        } catch (error) {
            fail(res, error);
        }
    });

    return {
        server,
        registry,
        async close() {
            await registry.closeAll();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}
