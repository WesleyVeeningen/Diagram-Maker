// The data session: the one DuckDB engine of this editor, opening files into it, and
// running the queries of the views. Kept out of the editor store on purpose: the engine
// and the loaded tables are not spec and are never saved or undone.
import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Row } from '../../compiler/index.ts';
import { loadDataSource, type DataFile, type QueryEngine } from '../../data/index.ts';
import type { DataSource } from '../../spec/index.ts';
import { rowsFromResult } from './rows.ts';

export interface DataSessionState {
    // 'loading' while a file is read into DuckDB
    status: 'idle' | 'loading' | 'error';
    // The file being opened, or the one that failed
    fileName?: string;
    error?: string;
}

export interface DataSession {
    state: StoreApi<DataSessionState>;
    // Start DuckDB ahead of time, so the first file opens faster. Safe to call often.
    warmUp(): void;
    // Reads a file into DuckDB and returns its data source with the inferred fields.
    // Resolves with null when it failed; the error is in `state`.
    open(file: DataFile): Promise<DataSource | null>;
    // Runs a view query. Rejects with an AbortError when `signal` aborts.
    query(sql: string, signal?: AbortSignal): Promise<Row[]>;
}

export function createDataSession(startEngine: () => Promise<QueryEngine>): DataSession {
    const state = createStore<DataSessionState>()(() => ({ status: 'idle' }));
    let engine: Promise<QueryEngine> | undefined;

    // One engine for the whole session, started the first time anything needs it
    function getEngine(): Promise<QueryEngine> {
        engine ??= startEngine().catch((error: unknown) => {
            // Let a later call try again
            engine = undefined;
            throw error;
        });
        return engine;
    }

    return {
        state,
        warmUp() {
            getEngine().catch((error: unknown) => console.error('Could not start DuckDB:', error));
        },
        async open(file) {
            state.setState({ status: 'loading', fileName: file.name, error: undefined });
            try {
                const dataSource = await loadDataSource(await getEngine(), file);
                state.setState({ status: 'idle' });
                return dataSource;
            } catch (error) {
                console.error(`Could not open ${file.name}:`, error);
                const message = error instanceof Error ? error.message : String(error);
                state.setState({ status: 'error', error: message });
                return null;
            }
        },
        async query(sql, signal) {
            const result = await (await getEngine()).run(sql, { signal, tag: 'view' });
            return rowsFromResult(result);
        },
    };
}

export const DataSessionContext = createContext<DataSession | null>(null);

export function useDataSession(): DataSession {
    const session = useContext(DataSessionContext);
    if (!session) throw new Error('useDataSession needs a <DataSessionContext> above it');
    return session;
}

export function useDataSessionState<T>(selector: (state: DataSessionState) => T): T {
    return useStore(useDataSession().state, selector);
}
