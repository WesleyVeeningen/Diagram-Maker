// @vitest-environment node
import { createRequire } from 'node:module';
import path from 'node:path';
import { ConsoleLogger, createDuckDB, NODE_RUNTIME } from '@duckdb/duckdb-wasm/blocking';

const require = createRequire(import.meta.url);
const distFolder = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));

describe('DuckDB-WASM', () => {
    it('runs SELECT 42', async () => {
        // Load the plain (mvp) WASM build, no worker needed in Node
        const bundles = {
            mvp: { mainModule: path.join(distFolder, 'duckdb-mvp.wasm'), mainWorker: '' },
            eh: { mainModule: path.join(distFolder, 'duckdb-eh.wasm'), mainWorker: '' },
        };
        const db = await createDuckDB(bundles, new ConsoleLogger(), NODE_RUNTIME);
        await db.instantiate();

        // Run the query and read the single value back
        const connection = db.connect();
        const result = connection.query<{ answer: never }>('SELECT 42 AS answer');
        const answer = Number(result.getChild('answer')?.get(0));
        connection.close();

        expect(answer).toBe(42);
    });
});
