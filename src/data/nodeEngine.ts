// The blocking DuckDB-WASM build for Node (tests, scripts). Queries run on the calling
// thread, so a query can't be stopped halfway: the signal is only checked before and after.
// Never import this file from browser code.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { makeEngine, type QueryEngine } from './engine.ts';
import { EXTENSION_FOLDER } from './extensions.ts';

// The same files the app serves (extensions.ts), read straight from public/
const extensionFolder = fileURLToPath(
    new URL(`../../public/${EXTENSION_FOLDER}/`, import.meta.url),
);

// A name that can't resolve, so nothing ever goes out to the network for it
const REPOSITORY = 'https://duckdb-extensions.invalid';

// Without XMLHttpRequest, the Node build downloads extensions in a worker thread and caches
// them in ~/.duckdb, and it hangs when the download fails. With one, it does a synchronous
// GET. So while a LOAD runs we put in an XMLHttpRequest that answers from extensionFolder
// and knows no other URL.
class LocalExtensionRequest {
    status = 0;
    response: ArrayBuffer | null = null;
    responseType = '';
    private url = '';

    open(_method: string, url: string) {
        this.url = url;
    }

    setRequestHeader() {}

    send() {
        const file = this.url.startsWith(`${REPOSITORY}/`)
            ? path.join(extensionFolder, this.url.slice(REPOSITORY.length + 1))
            : null;
        if (!file || !fs.existsSync(file)) {
            console.error(
                `No DuckDB extension at ${file ?? this.url}. Run: node scripts/fetch-duckdb-extensions.mjs`,
            );
            this.status = 404;
            return;
        }
        const bytes = fs.readFileSync(file);
        this.status = 200;
        this.response = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
}

function withLocalExtensions<T>(run: () => T): T {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
    Object.defineProperty(globalThis, 'XMLHttpRequest', {
        value: LocalExtensionRequest,
        configurable: true,
        writable: true,
    });
    try {
        return run();
    } finally {
        // jsdom tests have an XMLHttpRequest of their own, which has to come back
        if (original) Object.defineProperty(globalThis, 'XMLHttpRequest', original);
        else delete (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    }
}

export async function createNodeEngine(): Promise<QueryEngine> {
    // Load the plain (mvp) WASM build straight from node_modules, no worker needed
    const require = createRequire(import.meta.url);
    const distFolder = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));
    const bundles = {
        mvp: { mainModule: path.join(distFolder, 'duckdb-mvp.wasm'), mainWorker: '' },
        eh: { mainModule: path.join(distFolder, 'duckdb-eh.wasm'), mainWorker: '' },
    };
    const db = await createDuckDB(bundles, new VoidLogger(), NODE_RUNTIME);
    await db.instantiate();
    const connection = db.connect();

    return makeEngine(
        {
            async query(sql) {
                // Only a LOAD fetches anything; the query runs synchronously, so the stand-in
                // is gone again before any other code runs
                return /^\s*LOAD\b/i.test(sql)
                    ? withLocalExtensions(() => connection.query(sql))
                    : connection.query(sql);
            },
            async registerFile(filePath, data) {
                const bytes =
                    data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
                db.registerFileBuffer(filePath, bytes);
            },
            async dropFile(filePath) {
                db.dropFile(filePath);
            },
            async copyFileToBuffer(filePath) {
                return db.copyFileToBuffer(filePath);
            },
            async insertArrow(table, ipc) {
                connection.insertArrowFromIPCStream(ipc, { name: table, create: true });
            },
            async close() {
                connection.close();
                db.reset();
            },
        },
        REPOSITORY,
    );
}
