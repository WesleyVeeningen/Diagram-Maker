// The DuckDB side of the viewer and of Share. One engine per page, started on first use.
import { createStore } from 'zustand/vanilla';
import { exportParquet, type QueryEngine } from '../data/index.ts';
import type { Id } from '../spec/index.ts';
import type { DataSession, DataSessionState } from '../ui/canvas/session.ts';
import { rowsFromResult } from '../ui/canvas/rows.ts';

// Starts the engine once; a start that failed may be tried again
export function sharedEngine(start: () => Promise<QueryEngine>): () => Promise<QueryEngine> {
    let engine: Promise<QueryEngine> | undefined;
    return () => {
        engine ??= start().catch((error: unknown) => {
            engine = undefined;
            throw error;
        });
        return engine;
    };
}

// A data session the editor's views and filter controls can query. The viewer opens no
// files through it: its data comes in with the workbook (load.ts).
export function viewerSession(engine: () => Promise<QueryEngine>): DataSession {
    return {
        state: createStore<DataSessionState>()(() => ({ status: 'idle' })),
        warmUp() {
            engine().catch((error: unknown) => console.error('Could not start DuckDB:', error));
        },
        async open() {
            return null;
        },
        async query(sql, signal) {
            return rowsFromResult(await (await engine()).run(sql, { signal, tag: 'viewer' }));
        },
    };
}

// What Share needs from the editor's engine: the Parquet of a loaded data source
export function parquetExporter(engine: () => Promise<QueryEngine>) {
    return async (dataSourceId: Id) => exportParquet(await engine(), dataSourceId);
}
