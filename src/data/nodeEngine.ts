// The blocking DuckDB-WASM build for Node (tests, scripts). Queries run on the calling
// thread, so a query can't be stopped halfway: the signal is only checked before and after.
// Never import this file from browser code.
import { createRequire } from 'node:module';
import path from 'node:path';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { makeEngine, type QueryEngine } from './engine.ts';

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

    return makeEngine({
        async query(sql) {
            return connection.query(sql);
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
        async close() {
            connection.close();
            db.reset();
        },
    });
}
