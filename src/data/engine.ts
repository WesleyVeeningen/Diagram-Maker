// The query engine every other module talks to. Two DuckDB-WASM builds sit behind it:
// the async one in a Web Worker for the browser (browserEngine.ts) and the blocking one
// for Node tests (nodeEngine.ts). Both go through makeEngine() below, so they behave the same.
import * as arrow from 'apache-arrow';
import { EXTENSIONS } from './extensions.ts';
import { quoteString } from './sql.ts';

export interface QueryResult {
    columns: { name: string; sqlType: string }[];
    rowCount: number;
    // Zero-copy columns for assemble()
    arrow: arrow.Table;
    elapsedMs: number;
}

export interface RunOptions {
    // Aborting rejects with an AbortError. The browser engine also stops the query in DuckDB.
    signal?: AbortSignal;
    // Shows up in timing logs, like 'sheet1:marks'
    tag?: string;
}

export interface QueryEngine {
    run(sql: string, opts?: RunOptions): Promise<QueryResult>;
    // Puts a file in DuckDB's virtual file system and returns the path to use in SQL
    registerFile(name: string, data: Uint8Array | File): Promise<string>;
    dropFile(name: string): Promise<void>;
    // Reads a file DuckDB wrote (for example with COPY ... TO) back out
    copyFileToBuffer(name: string): Promise<Uint8Array>;
    // Creates table `table` from an Arrow IPC stream, like a file (a server extract, #32)
    insertArrow(table: string, ipc: Uint8Array): Promise<void>;
    close(): Promise<void>;
}

// What a DuckDB build has to give makeEngine()
export interface EngineBackend {
    query(sql: string, signal?: AbortSignal): Promise<arrow.Table>;
    registerFile(path: string, data: Uint8Array | File): Promise<void>;
    dropFile(path: string): Promise<void>;
    copyFileToBuffer(path: string): Promise<Uint8Array>;
    insertArrow(table: string, ipc: Uint8Array): Promise<void>;
    close(): Promise<void>;
}

// Every file we hand DuckDB lives in this folder. It is the only place DuckDB may read or
// write once external access is off, so a crafted workbook can't fetch URLs (risk R7).
export const FILE_FOLDER = 'files/';

export function abortError(): DOMException {
    return new DOMException('The query was cancelled', 'AbortError');
}

export function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError';
}

// File names come from the user. Keep them readable but without path tricks.
function filePath(name: string): string {
    return FILE_FOLDER + name.replace(/[\\/]/g, '_');
}

// Arrow type -> the DuckDB type name it came from (close enough for the compiler)
export function sqlTypeOfArrow(type: arrow.DataType): string {
    if (arrow.DataType.isUtf8(type) || arrow.DataType.isLargeUtf8(type)) return 'VARCHAR';
    if (arrow.DataType.isBool(type)) return 'BOOLEAN';
    if (arrow.DataType.isInt(type)) {
        const names: Record<number, string> = {
            8: 'TINYINT',
            16: 'SMALLINT',
            32: 'INTEGER',
            64: 'BIGINT',
        };
        return (type.isSigned ? '' : 'U') + names[type.bitWidth];
    }
    if (arrow.DataType.isFloat(type)) return type.precision === 2 ? 'DOUBLE' : 'FLOAT';
    if (arrow.DataType.isDecimal(type)) return `DECIMAL(${type.precision},${type.scale})`;
    if (arrow.DataType.isDate(type)) return 'DATE';
    if (arrow.DataType.isTimestamp(type)) return type.timezone ? 'TIMESTAMPTZ' : 'TIMESTAMP';
    if (arrow.DataType.isTime(type)) return 'TIME';
    if (arrow.DataType.isBinary(type)) return 'BLOB';
    return String(type);
}

// extensionRepository: where DuckDB gets the Parquet and JSON extensions, our own copies
// (extensions.ts), never DuckDB's site
export async function makeEngine(
    backend: EngineBackend,
    extensionRepository: string,
): Promise<QueryEngine> {
    // Load the Parquet and JSON readers while we still may, then lock DuckDB down to our
    // folder. A reader that fails to load only breaks its own file type, so CSV keeps working.
    await backend.query(`SET allowed_directories = ['${FILE_FOLDER}']`);
    for (const setting of ['custom_extension_repository', 'autoinstall_extension_repository']) {
        await backend.query(`SET ${setting} = ${quoteString(extensionRepository)}`);
    }
    for (const extension of EXTENSIONS) {
        try {
            await backend.query(`LOAD ${extension}`);
        } catch (error) {
            console.error(`Could not load the ${extension} extension:`, error);
        }
    }
    await backend.query('SET enable_external_access = false');

    // The same SQL already in flight gets the same promise (architecture §8)
    const inFlight = new Map<string, Promise<QueryResult>>();

    async function runOnce(sql: string, opts: RunOptions): Promise<QueryResult> {
        if (opts.signal?.aborted) throw abortError();
        const start = performance.now();
        const table = await backend.query(sql, opts.signal);
        if (opts.signal?.aborted) throw abortError();
        return {
            columns: table.schema.fields.map((field) => ({
                name: field.name,
                sqlType: sqlTypeOfArrow(field.type),
            })),
            rowCount: table.numRows,
            arrow: table,
            elapsedMs: performance.now() - start,
        };
    }

    return {
        run(sql, opts = {}) {
            // A query that can be cancelled has its own promise, so one caller's abort
            // never cancels another caller's result
            if (opts.signal) return runOnce(sql, opts);

            const running = inFlight.get(sql);
            if (running) return running;
            const promise = runOnce(sql, opts).finally(() => inFlight.delete(sql));
            inFlight.set(sql, promise);
            return promise;
        },
        async registerFile(name, data) {
            const path = filePath(name);
            await backend.registerFile(path, data);
            return path;
        },
        dropFile: (name) => backend.dropFile(filePath(name)),
        copyFileToBuffer: (name) => backend.copyFileToBuffer(filePath(name)),
        insertArrow: (table, ipc) => backend.insertArrow(table, ipc),
        close: () => backend.close(),
    };
}
