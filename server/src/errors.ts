// Errors the API sends back. Every message is written for the person in the app and never
// carries a connection string, a password or the server's own config.

export type ErrorCode =
    // The request itself: bad JSON, missing fields, too big
    | 'bad_request'
    // No token, or the wrong one
    | 'unauthorized'
    // Origin or Host not on the allow-list
    | 'forbidden_origin'
    | 'not_found'
    // Could not open a connection: wrong host, port, database, user or password
    | 'connect_failed'
    // The live query can never run: a write, a second statement, another table
    | 'refused'
    // Valid, but live mode doesn't translate it to Postgres yet: the app falls back to an extract
    | 'unsupported'
    // statement_timeout fired
    | 'timeout'
    // More rows or bytes than the server sends back
    | 'too_large'
    // Postgres rejected the query (a type error, a missing column)
    | 'query_failed'
    | 'internal';

const statusOf: Record<ErrorCode, number> = {
    bad_request: 400,
    unauthorized: 401,
    forbidden_origin: 403,
    not_found: 404,
    connect_failed: 502,
    refused: 403,
    unsupported: 422,
    timeout: 504,
    too_large: 413,
    query_failed: 400,
    internal: 500,
};

export class ApiError extends Error {
    readonly code: ErrorCode;
    readonly status: number;

    constructor(code: ErrorCode, message: string) {
        super(message);
        this.name = 'ApiError';
        this.code = code;
        this.status = statusOf[code];
    }
}

// Removes every secret from a message, and anything that looks like a connection string.
// Applied to everything that leaves the server or goes to the log.
export function redact(message: string, secrets: readonly string[] = []): string {
    let text = message;
    for (const secret of secrets) {
        if (secret) text = text.split(secret).join('[redacted]');
    }
    return text
        .replace(/\b(postgres(?:ql)?):\/\/[^\s'"]*/gi, '$1://[redacted]')
        .replace(/password\s*=\s*\S+/gi, 'password=[redacted]');
}

// Postgres error codes we turn into something the app can act on
// (https://www.postgresql.org/docs/current/errcodes-appendix.html)
const CONNECT_MESSAGES: Record<string, string> = {
    '28P01': 'Postgres rejected the user name or password',
    '28000': 'Postgres rejected this user',
    '3D000': 'That database does not exist',
    '42501': 'This user may not read that',
    '53300': 'Postgres has too many connections open',
};

interface PgLikeError {
    code?: string;
    message?: string;
}

function isPgLike(error: unknown): error is PgLikeError {
    return typeof error === 'object' && error !== null && 'message' in error;
}

// A failed connect -> a safe ApiError. Network codes come from Node, the rest from Postgres.
export function connectError(error: unknown, where: string): ApiError {
    const code = isPgLike(error) ? error.code : undefined;
    if (code && CONNECT_MESSAGES[code])
        return new ApiError('connect_failed', CONNECT_MESSAGES[code]);
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        return new ApiError('connect_failed', `Could not reach a database at ${where}`);
    }
    if (code === 'ETIMEDOUT' || /timeout/i.test(isPgLike(error) ? (error.message ?? '') : '')) {
        return new ApiError('connect_failed', `Connecting to ${where} timed out`);
    }
    if (isPgLike(error) && /SSL|certificate|self.signed/i.test(error.message ?? '')) {
        return new ApiError(
            'connect_failed',
            'The SSL connection failed. Check the SSL mode, or the server certificate',
        );
    }
    return new ApiError('connect_failed', `Could not connect to ${where}`);
}

// A failed query -> a safe ApiError. Postgres messages are about the query (a missing
// column, a type), never about the connection, but they still pass through redact().
export function queryError(error: unknown, secrets: readonly string[]): ApiError {
    if (error instanceof ApiError) return error;
    const pg = isPgLike(error) ? error : {};
    if (pg.code === '57014') {
        return new ApiError('timeout', 'The query took too long and was stopped');
    }
    if (pg.code === '25006') {
        return new ApiError('refused', 'Only reading is allowed: the query tried to write');
    }
    if (pg.code === '42501') return new ApiError('query_failed', 'This user may not read that');
    if (pg.code && /^[0-9A-Z]{5}$/.test(pg.code) && pg.message) {
        return new ApiError('query_failed', redact(pg.message, secrets));
    }
    if (/timeout exceeded when trying to connect/i.test(pg.message ?? '')) {
        return new ApiError('timeout', 'Every database connection is busy. Try again in a moment.');
    }
    if (/Query read timeout/i.test(pg.message ?? '')) {
        return new ApiError('timeout', 'The database stopped answering');
    }
    if (pg.code === 'ECONNREFUSED' || pg.code === 'ECONNRESET') {
        return new ApiError('connect_failed', 'Lost the connection to the database');
    }
    return new ApiError('internal', 'Something went wrong on the server');
}
