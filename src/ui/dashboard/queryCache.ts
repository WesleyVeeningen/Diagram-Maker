// One query per SQL for a whole dashboard. Zones that ask for the same SQL (the same sheet
// twice, or two sheets that happen to compile alike) share one DuckDB run, and its rows
// stay around for the next zone that asks.
//
// Every zone keeps its own AbortSignal: when one zone stops waiting it gets an AbortError,
// and the shared query is only cancelled once nobody is waiting for it anymore.
import type { Row } from '../../compiler/index.ts';

export type RunQuery = (sql: string, signal: AbortSignal) => Promise<Row[]>;

export interface SharedQuery {
    query(sql: string, signal: AbortSignal): Promise<Row[]>;
    // How many queries really ran, for tests
    readonly runs: number;
}

interface Running {
    promise: Promise<Row[]>;
    controller: AbortController;
    waiting: number;
}

const abortError = () => new DOMException('The query was cancelled', 'AbortError');

export function createSharedQuery(run: RunQuery, size = 64): SharedQuery {
    const results = new Map<string, Row[]>();
    const running = new Map<string, Running>();
    let runs = 0;

    function remember(sql: string, rows: Row[]) {
        results.set(sql, rows);
        // Oldest result goes first
        if (results.size > size) results.delete(results.keys().next().value!);
    }

    function start(sql: string): Running {
        const controller = new AbortController();
        runs++;
        const promise = run(sql, controller.signal).then((rows) => {
            if (!controller.signal.aborted) remember(sql, rows);
            return rows;
        });
        const entry: Running = { promise, controller, waiting: 0 };
        // Gone from the list once it settles, whatever the outcome
        promise.then(
            () => forget(sql, entry),
            () => forget(sql, entry),
        );
        running.set(sql, entry);
        return entry;
    }

    // Only this run: a cancelled run settling late must not drop the run that replaced it
    function forget(sql: string, entry: Running) {
        if (running.get(sql) === entry) running.delete(sql);
    }

    return {
        get runs() {
            return runs;
        },

        query(sql, signal) {
            if (signal.aborted) return Promise.reject(abortError());

            const done = results.get(sql);
            if (done) {
                // Most recently used goes last
                results.delete(sql);
                results.set(sql, done);
                return Promise.resolve(done);
            }

            const entry = running.get(sql) ?? start(sql);
            entry.waiting++;

            return new Promise<Row[]>((resolve, reject) => {
                let settled = false;
                const leave = () => {
                    settled = true;
                    entry.waiting--;
                    signal.removeEventListener('abort', onAbort);
                };
                function onAbort() {
                    if (settled) return;
                    leave();
                    // The last zone waiting for it: stop DuckDB too, and let the next ask for
                    // this SQL start a fresh run instead of joining the cancelled one
                    if (entry.waiting === 0) {
                        entry.controller.abort();
                        forget(sql, entry);
                    }
                    reject(abortError());
                }
                signal.addEventListener('abort', onAbort);
                entry.promise.then(
                    (rows) => {
                        if (settled) return;
                        leave();
                        resolve(rows);
                    },
                    (error: unknown) => {
                        if (settled) return;
                        leave();
                        reject(error);
                    },
                );
            });
        },
    };
}
