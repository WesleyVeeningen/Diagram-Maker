// DuckDB-WASM in its own Web Worker, for the app. The .wasm and worker files are served by
// Vite from node_modules (no CDN), and we start with the single-threaded builds (§8). The
// Parquet and JSON extensions come from our own site too (extensions.ts, #51).
import * as duckdb from '@duckdb/duckdb-wasm';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import * as arrow from 'apache-arrow';
import { abortError, makeEngine, type QueryEngine } from './engine.ts';
import { EXTENSION_FOLDER } from './extensions.ts';

export interface EngineOptions {
    // 'auto' picks the exception-handling build when the browser supports it
    bundle?: 'auto' | 'eh' | 'mvp';
}

// Our copy of the extensions, next to the app. The worker needs an absolute URL.
function extensionRepository(): string {
    return new URL(import.meta.env.BASE_URL + EXTENSION_FOLDER, location.href).href;
}

const bundles: duckdb.DuckDBBundles = {
    mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
    eh: { mainModule: ehWasm, mainWorker: ehWorker },
};

export async function createEngine(opts: EngineOptions = {}): Promise<QueryEngine> {
    // Pick the build and start the worker
    const choice = opts.bundle ?? 'auto';
    const bundle =
        choice === 'auto'
            ? await duckdb.selectBundle(bundles)
            : { ...bundles[choice]!, pthreadWorker: null };
    const worker = new Worker(bundle.mainWorker!);
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);

    return makeEngine(
        {
            async query(sql, signal) {
                // One connection per query, so cancelling one never touches another
                const connection = await db.connect();
                const cancel = () => void connection.cancelSent();
                signal?.addEventListener('abort', cancel);
                try {
                    // send() runs the query in steps and polls, which is what lets
                    // cancelSent() stop it between steps (Q6)
                    const reader = await connection.send(sql);
                    const batches: arrow.RecordBatch[] = [];
                    for await (const batch of reader) batches.push(batch);
                    return new arrow.Table(reader.schema, batches);
                } catch (error) {
                    if (signal?.aborted) throw abortError();
                    throw error;
                } finally {
                    signal?.removeEventListener('abort', cancel);
                    await connection.close();
                }
            },
            async registerFile(path, data) {
                if (data instanceof Uint8Array) {
                    // The buffer is transferred to the worker, which empties it here. Send a
                    // copy so the caller can keep using its bytes.
                    await db.registerFileBuffer(path, data.slice());
                } else {
                    // DuckDB reads the File in slices, so a big CSV is never copied whole into JS
                    await db.registerFileHandle(
                        path,
                        data,
                        duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
                        true,
                    );
                }
            },
            async dropFile(path) {
                await db.dropFile(path);
            },
            copyFileToBuffer: (path) => db.copyFileToBuffer(path),
            async insertArrow(table, ipc) {
                const connection = await db.connect();
                try {
                    // Transferred to the worker like a file buffer: send a copy
                    await connection.insertArrowFromIPCStream(ipc.slice(), {
                        name: table,
                        create: true,
                    });
                } finally {
                    await connection.close();
                }
            },
            async close() {
                await db.terminate();
            },
        },
        extensionRepository(),
    );
}
