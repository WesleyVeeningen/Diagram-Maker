/// <reference lib="dom" />
// Packaged workbook test page: a .dmwx round-trip in a real browser, with the real DuckDB
// worker, driven by tests/e2e/dmwx.spec.ts. Load a CSV, pack it (Parquet inside a zip),
// unpack it, and open the Parquet again in a fresh engine, like another session would.

import {
    createEngine,
    exportParquet,
    loadDataSource,
    viewName,
    type QueryEngine,
} from '../../../src/data/index.ts';
import { addDataSource, createWorkbook } from '../../../src/spec/index.ts';
import { packWorkbook, unpackWorkbook } from '../../../src/workbook/index.ts';

async function rows(engine: QueryEngine, sql: string) {
    const result = await engine.run(sql);
    return result.arrow.toArray().map((row) => row.toJSON() as Record<string, unknown>);
}

// A few numbers that change if any row or value got lost on the way
async function summary(engine: QueryEngine, dataSourceId: string) {
    const [row] = await rows(
        engine,
        `SELECT count(*)::INTEGER AS n, round(sum("sales"), 2)::DOUBLE AS sales,
            count(DISTINCT "region")::INTEGER AS regions, min("order_date")::VARCHAR AS first
         FROM ${viewName(dataSourceId)}`,
    );
    return row;
}

// Which extensions are loaded, and where DuckDB was told to get them
async function extensions(engine: QueryEngine) {
    const loaded = await rows(
        engine,
        `SELECT extension_name AS name FROM duckdb_extensions()
         WHERE loaded AND extension_name IN ('parquet', 'json') ORDER BY 1`,
    );
    const [setting] = await rows(
        engine,
        `SELECT current_setting('custom_extension_repository') AS repository`,
    );
    return { loaded: loaded.map((row) => row.name), repository: setting.repository };
}

const api = {
    async roundTrip(csv: string, json: string, bundle: 'eh' | 'mvp') {
        const first = await createEngine({ bundle });
        const loaded = await loadDataSource(first, {
            name: 'orders.csv',
            bytes: new TextEncoder().encode(csv),
        });
        const dataSource = { ...loaded, connection: { ...loaded.connection, embedded: true } };
        const before = await summary(first, dataSource.id);
        const packed = await packWorkbook(addDataSource(createWorkbook(), dataSource), (id) =>
            exportParquet(first, id),
        );
        await first.close();

        const unpacked = unpackWorkbook(packed);
        if (!unpacked.ok) throw new Error(JSON.stringify(unpacked.diagnostics));
        const second = await createEngine({ bundle });
        const reopened = await loadDataSource(
            second,
            { name: `${dataSource.id}.parquet`, bytes: unpacked.value.data[dataSource.id] },
            unpacked.value.workbook.dataSources[0],
        );
        const after = await summary(second, reopened.id);

        // The JSON reader too
        const fromJson = await loadDataSource(second, {
            name: 'points.json',
            bytes: new TextEncoder().encode(json),
        });
        const [jsonRows] = await rows(
            second,
            `SELECT count(*)::INTEGER AS n FROM ${viewName(fromJson.id)}`,
        );
        const result = {
            packedBytes: packed.byteLength,
            format: reopened.connection.kind === 'file' ? reopened.connection.format : null,
            before,
            after,
            jsonRows: jsonRows.n,
            ...(await extensions(second)),
        };
        await second.close();
        return result;
    },
};

declare global {
    interface Window {
        __dmwx: typeof api;
    }
}

window.__dmwx = api;
document.body.dataset.ready = 'true';
