// @vitest-environment node
// The self-hosted DuckDB extensions (#51): the pinned files match the DuckDB we ship, they
// are all there, and the engine loads them from our copy without asking anyone else.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import packageJson from '../../package.json' with { type: 'json' };
import type { QueryEngine } from './engine.ts';
import {
    DUCKDB_VERSION,
    DUCKDB_WASM_VERSION,
    EXTENSION_FOLDER,
    extensionFiles,
    EXTENSIONS,
} from './extensions.ts';
import { exportParquet, loadDataSource } from './load.ts';
import { createNodeEngine } from './nodeEngine.ts';

const folder = new URL(`../../public/${EXTENSION_FOLDER}/`, import.meta.url);

async function rows(engine: QueryEngine, sql: string) {
    const result = await engine.run(sql);
    return result.arrow.toArray().map((row) => row.toJSON() as Record<string, unknown>);
}

describe('the pinned extension files', () => {
    it('are for the @duckdb/duckdb-wasm in package.json', () => {
        expect(packageJson.dependencies['@duckdb/duckdb-wasm']).toBe(DUCKDB_WASM_VERSION);
    });

    it.each(extensionFiles())('$path is there with its pinned hash', ({ path, sha256 }) => {
        const bytes = fs.readFileSync(new URL(path, folder));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);
    });
});

describe('an engine with the extensions', () => {
    let engine: QueryEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(() => engine?.close());

    it('runs the DuckDB version the files were built for', async () => {
        const [row] = await rows(engine, 'SELECT version() AS version');
        expect(row.version).toBe(DUCKDB_VERSION);
    });

    it('loaded Parquet and JSON from our copy', async () => {
        const loaded = await rows(
            engine,
            `SELECT extension_name AS name FROM duckdb_extensions() WHERE loaded ORDER BY 1`,
        );
        expect(loaded.map((row) => row.name)).toEqual(expect.arrayContaining([...EXTENSIONS]));
        const [setting] = await rows(
            engine,
            `SELECT current_setting('custom_extension_repository') AS repository`,
        );
        expect(setting.repository).toBe('https://duckdb-extensions.invalid');
    });

    it('writes and reads Parquet and reads JSON', async () => {
        const csv = await loadDataSource(engine, {
            name: 'tiny.csv',
            bytes: new TextEncoder().encode('city,sales\nKraków,1.5\nOslo,-2\n'),
        });
        const parquet = await exportParquet(engine, csv.id);
        expect(new TextDecoder().decode(parquet.slice(0, 4))).toBe('PAR1');

        const again = await loadDataSource(engine, { name: 'tiny.parquet', bytes: parquet });
        expect(again.connection).toMatchObject({ format: 'parquet' });
        const json = await loadDataSource(engine, {
            name: 'tiny.json',
            bytes: new TextEncoder().encode('[{"city":"Kraków","sales":1.5}]'),
        });
        expect(json.connection).toMatchObject({ format: 'json' });
    });
});
