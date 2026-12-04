// The gate every request passes: Host, Origin, CORS and the token. No database needed.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { redact } from '../src/errors.ts';
import { APP_ORIGIN, startServer, type TestServer } from './serve.ts';

let server: TestServer;

beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    server = await startServer();
});

afterAll(async () => {
    await server.close();
    vi.restoreAllMocks();
});

// node:http directly, so the test controls every header (fetch would add its own Origin
// rules and refuse to set Host)
function call(
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    const url = new URL(path, server.url);
    return new Promise((resolve, reject) => {
        const req = http.request(
            url,
            { method: options.method ?? 'GET', headers: options.headers },
            (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => (body += chunk));
                res.on('end', () =>
                    resolve({ status: res.statusCode!, headers: res.headers, body }),
                );
            },
        );
        req.on('error', reject);
        req.end(options.body);
    });
}

const auth = () => ({ Authorization: `Bearer ${server.token}` });

describe('the session token', () => {
    it('answers with the right token', async () => {
        const res = await call('/api/health', { headers: auth() });
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ ok: true });
    });

    it('rejects a request without the token', async () => {
        const res = await call('/api/health');
        expect(res.status).toBe(401);
        expect(JSON.parse(res.body).error.code).toBe('unauthorized');
    });

    it('rejects a wrong token, and one in another form', async () => {
        for (const value of ['Bearer nope', server.token, `Basic ${server.token}`, 'Bearer ']) {
            const res = await call('/api/health', { headers: { Authorization: value } });
            expect(res.status).toBe(401);
        }
    });

    it('needs the token for every endpoint, before looking at the body', async () => {
        const res = await call('/api/connections', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ host: 'localhost', database: 'x', user: 'y' }),
        });
        expect(res.status).toBe(401);
    });

    it('makes a new random token on every start', () => {
        const a = loadConfig({}).token;
        const b = loadConfig({}).token;
        expect(a).not.toBe(b);
        expect(a.length).toBeGreaterThanOrEqual(43);
    });
});

describe('Origin and CORS', () => {
    it('rejects a disallowed Origin, even with the right token', async () => {
        const res = await call('/api/health', {
            headers: { ...auth(), Origin: 'https://evil.example' },
        });
        expect(res.status).toBe(403);
        expect(JSON.parse(res.body).error.code).toBe('forbidden_origin');
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('rejects a preflight from a disallowed Origin', async () => {
        const res = await call('/api/connections', {
            method: 'OPTIONS',
            headers: {
                Origin: 'http://localhost:9999',
                'Access-Control-Request-Method': 'POST',
            },
        });
        expect(res.status).toBe(403);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('answers the app origin with strict CORS', async () => {
        const preflight = await call('/api/connections', {
            method: 'OPTIONS',
            headers: {
                Origin: APP_ORIGIN,
                'Access-Control-Request-Method': 'POST',
                'Access-Control-Request-Headers': 'authorization, content-type',
            },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
        expect(preflight.headers['access-control-allow-methods']).toBe('GET, POST, DELETE');
        expect(preflight.headers['access-control-allow-headers']).toBe(
            'Authorization, Content-Type',
        );
        expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
        expect(preflight.headers.vary).toBe('Origin');

        const res = await call('/api/health', { headers: { ...auth(), Origin: APP_ORIGIN } });
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
    });

    it('rejects a Host it does not serve (DNS rebinding)', async () => {
        const res = await call('/api/health', {
            headers: { ...auth(), Host: 'attacker.example:8787' },
        });
        expect(res.status).toBe(403);
    });
});

describe('requests', () => {
    it('takes JSON bodies only', async () => {
        const res = await call('/api/connections', {
            method: 'POST',
            headers: { ...auth(), 'Content-Type': 'text/plain' },
            body: '{}',
        });
        expect(res.status).toBe(400);
    });

    it('refuses a body over the limit', async () => {
        const res = await call('/api/connections', {
            method: 'POST',
            headers: { ...auth(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ host: 'x'.repeat(2 * 1024 * 1024) }),
        });
        expect(res.status).toBe(413);
    });

    it('checks what a connection needs before connecting', async () => {
        const res = await call('/api/connections', {
            method: 'POST',
            headers: { ...auth(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ host: 'user:pw@db', database: 'x', user: 'y' }),
        });
        expect(res.status).toBe(400);
    });

    it('says a closed connection is gone', async () => {
        const res = await call('/api/connections/nope/schemas', { headers: auth() });
        expect(res.status).toBe(404);
    });

    it('logs method, path and status, never the token or a body', async () => {
        const log = vi.mocked(console.log);
        log.mockClear();
        await call('/api/health', { headers: auth() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const lines = log.mock.calls.map((args) => args.join(' '));
        expect(lines.some((line) => /^GET \/api\/health 200 \d+ms$/.test(line))).toBe(true);
        expect(lines.join('\n')).not.toContain(server.token);
    });

    it('logs a connection by its route, not its id', async () => {
        const log = vi.mocked(console.log);
        log.mockClear();
        await call('/api/connections/some-connection-id/schemas', { headers: auth() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const lines = log.mock.calls.map((args) => args.join(' '));
        expect(lines).toContainEqual(
            expect.stringMatching(/^GET \/api\/connections\/:id\/schemas 404/),
        );
        expect(lines.join('\n')).not.toContain('some-connection-id');
    });
});

// A made-up value to look for: generated, so no secret-looking string sits in the repo
const canary = () => `canary-${randomBytes(9).toString('base64url')}`;

// A raw HTTP/1.1 request, so the target can be anything a client might send
function rawRequest(target: string, headers: Record<string, string>): Promise<string> {
    const { port } = new URL(server.url);
    return new Promise((resolve, reject) => {
        const socket = net.connect(Number(port), '127.0.0.1');
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => (text += chunk));
        socket.on('end', () => resolve(text.split('\r\n')[0] ?? ''));
        socket.on('error', reject);
        const lines = Object.entries(headers).map(([key, value]) => `${key}: ${value}`);
        socket.write(
            `GET ${target} HTTP/1.1\r\n${lines.join('\r\n')}\r\nConnection: close\r\n\r\n`,
        );
    });
}

describe('request targets', () => {
    it('survives targets a URL parser rejects, with or without the token', async () => {
        const host = new URL(server.url).host;
        for (const target of ['//[', '//[/api/health', 'http://[', '*', '//evil.example/api']) {
            const strange = await rawRequest(target, { Host: 'evil.example' });
            expect(strange).toMatch(/^HTTP\/1\.1 4\d\d/);
            const authed = await rawRequest(target, { Host: host, ...auth() });
            expect(authed).toMatch(/^HTTP\/1\.1 400/);
        }
        const res = await call('/api/health', { headers: auth() });
        expect(res.status).toBe(200);
    });
});

// A stand-in database on loopback that asks for a cleartext password and keeps what it gets
async function passwordCatcher(): Promise<{
    port: number;
    received(): string | undefined;
    close(): void;
}> {
    let received: string | undefined;
    const fake = net.createServer((socket) => {
        let started = false;
        socket.on('error', () => {});
        socket.on('data', (data: Buffer) => {
            if (!started) {
                started = true;
                // AuthenticationCleartextPassword
                const ask = Buffer.alloc(9);
                ask.write('R');
                ask.writeInt32BE(8, 1);
                ask.writeInt32BE(3, 5);
                socket.write(ask);
                return;
            }
            if (data[0] === 0x70) {
                received = data.subarray(5, data.length - 1).toString('utf8');
                socket.destroy();
            }
        });
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const { port } = fake.address() as net.AddressInfo;
    return { port, received: () => received, close: () => fake.close() };
}

describe('server-side passwords', () => {
    it('never sends PGPASSWORD or a pinned password to a host the app named', async () => {
        const fake = await passwordCatcher();
        const before = process.env.PGPASSWORD;
        process.env.PGPASSWORD = canary();
        const pinned = await startServer({
            pinned: {
                host: 'db.internal',
                port: 5432,
                database: 'analytics',
                user: 'reader',
                password: canary(),
                sslMode: 'disable',
            },
        });
        try {
            const res = await fetch(`${pinned.url}/api/connections`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${pinned.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    host: '127.0.0.1',
                    port: fake.port,
                    database: 'analytics',
                    user: 'reader',
                    sslMode: 'disable',
                }),
            });
            expect(res.status).toBe(502);
            const body = await res.text();
            expect(fake.received()).toBe('');
            expect(body).not.toContain('canary');
        } finally {
            if (before === undefined) delete process.env.PGPASSWORD;
            else process.env.PGPASSWORD = before;
            fake.close();
            await pinned.close();
        }
    });

    it('sends a pinned password with the pinned SSL mode, whatever the app asks for', async () => {
        const fake = await passwordCatcher();
        const pinned = await startServer({
            pinned: {
                host: '127.0.0.1',
                port: fake.port,
                database: 'analytics',
                user: 'reader',
                password: canary(),
                sslMode: 'require',
            },
        });
        try {
            const res = await fetch(`${pinned.url}/api/connections`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${pinned.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    host: '127.0.0.1',
                    port: fake.port,
                    database: 'analytics',
                    user: 'reader',
                    sslMode: 'disable',
                }),
            });
            expect(res.status).toBe(502);
            // The stand-in speaks no SSL, so the password was never sent in the clear
            expect(fake.received()).toBeUndefined();
        } finally {
            fake.close();
            await pinned.close();
        }
    });

    it('reads a pinned login only when all of it is set', () => {
        const pinnedValue = canary();
        expect(loadConfig({}).pinned).toBeUndefined();
        expect(() => loadConfig({ DM_PG_PASSWORD: 'x' })).toThrow(/DM_PG_HOST/);
        expect(
            loadConfig({
                DM_PG_HOST: 'db',
                DM_PG_DATABASE: 'd',
                DM_PG_USER: 'u',
                DM_PG_PASSWORD: pinnedValue,
            }).pinned,
        ).toEqual({
            host: 'db',
            port: 5432,
            database: 'd',
            user: 'u',
            password: pinnedValue,
            sslMode: 'verify-full',
        });
    });
});

describe('redact', () => {
    it('removes secrets and connection strings', () => {
        expect(redact('password authentication failed for hunter2', ['hunter2'])).toBe(
            'password authentication failed for [redacted]',
        );
        expect(redact('at postgres://me:hunter2@db:5432/x')).toBe('at postgres://[redacted]');
        expect(redact('host=db password=hunter2 user=me')).toBe(
            'host=db password=[redacted] user=me',
        );
    });
});

// A stand-in database that lets anyone in (after `delayMs`), then hangs up on the first query
async function hangUpDatabase(delayMs = 0): Promise<{ port: number; close(): void }> {
    const fake = net.createServer((socket) => {
        let started = false;
        socket.on('error', () => {});
        socket.on('data', () => {
            if (started) {
                socket.destroy();
                return;
            }
            started = true;
            setTimeout(() => {
                // AuthenticationOk, then ReadyForQuery (idle)
                const ok = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
                const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
                socket.write(Buffer.concat([ok, ready]));
            }, delayMs);
        });
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const { port } = fake.address() as net.AddressInfo;
    return { port, close: () => fake.close() };
}

describe('a database that misbehaves', () => {
    const connect = (target: TestServer, port: number) =>
        fetch(`${target.url}/api/connections`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${target.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                host: '127.0.0.1',
                port,
                database: 'x',
                user: 'y',
                password: randomBytes(6).toString('hex'),
                sslMode: 'disable',
            }),
        });

    it('hanging up during the connect check is an error, not a crash', async () => {
        const fake = await hangUpDatabase();
        try {
            const res = await connect(server, fake.port);
            expect(res.status).toBe(502);
            expect((await call('/api/health', { headers: auth() })).status).toBe(200);
        } finally {
            fake.close();
        }
    });

    it('counts connects in progress against the limit', async () => {
        const fake = await hangUpDatabase(300);
        const one = await startServer({ maxConnections: 1 });
        try {
            const statuses = await Promise.all([
                connect(one, fake.port).then((res) => res.status),
                connect(one, fake.port).then((res) => res.status),
            ]);
            expect(statuses.sort()).toEqual([400, 502]);
        } finally {
            fake.close();
            await one.close();
        }
    });
});
