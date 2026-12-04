import { createSharedQuery } from './queryCache.ts';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

describe('createSharedQuery', () => {
    it('runs one query for zones that ask for the same SQL at once', async () => {
        const pending = deferred<{ v: number }[]>();
        const run = vi.fn(() => pending.promise);
        const shared = createSharedQuery(run);

        const a = shared.query('SELECT 1', new AbortController().signal);
        const b = shared.query('SELECT 1', new AbortController().signal);
        pending.resolve([{ v: 1 }]);
        expect(await a).toEqual([{ v: 1 }]);
        expect(await b).toEqual([{ v: 1 }]);
        expect(shared.runs).toBe(1);

        // Later asks come from the cache
        expect(await shared.query('SELECT 1', new AbortController().signal)).toEqual([{ v: 1 }]);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('keeps the query running while another zone still waits for it', async () => {
        const pending = deferred<{ v: number }[]>();
        let signal: AbortSignal | undefined;
        const shared = createSharedQuery((_sql, s) => {
            signal = s;
            return pending.promise;
        });

        const first = new AbortController();
        const a = shared.query('q', first.signal);
        const b = shared.query('q', new AbortController().signal);
        first.abort();
        await expect(a).rejects.toMatchObject({ name: 'AbortError' });
        expect(signal?.aborted).toBe(false);

        pending.resolve([{ v: 2 }]);
        expect(await b).toEqual([{ v: 2 }]);
    });

    it('cancels the query once nobody waits for it', async () => {
        let signal: AbortSignal | undefined;
        const shared = createSharedQuery((_sql, s) => {
            signal = s;
            return new Promise(() => {});
        });
        const only = new AbortController();
        const a = shared.query('q', only.signal);
        only.abort();
        await expect(a).rejects.toMatchObject({ name: 'AbortError' });
        expect(signal?.aborted).toBe(true);
    });

    it('starts a fresh query when the same SQL is asked for right after a cancel', async () => {
        // DuckDB rejects a cancelled query some time after the abort. A zone that asks
        // again in that gap must not join the cancelled run.
        const runs: { signal: AbortSignal; done: ReturnType<typeof deferred<{ v: number }[]>> }[] =
            [];
        const shared = createSharedQuery((_sql, signal) => {
            const done = deferred<{ v: number }[]>();
            runs.push({ signal, done });
            return done.promise;
        });

        const first = new AbortController();
        const a = shared.query('q', first.signal);
        first.abort();
        await expect(a).rejects.toMatchObject({ name: 'AbortError' });

        const b = shared.query('q', new AbortController().signal);
        expect(runs).toHaveLength(2);
        expect(runs[1]!.signal.aborted).toBe(false);

        // The cancelled run settling late must not drop the new one from the list
        runs[0]!.done.resolve([{ v: 0 }]);
        await Promise.resolve();
        const c = shared.query('q', new AbortController().signal);
        expect(runs).toHaveLength(2);

        runs[1]!.done.resolve([{ v: 4 }]);
        expect(await b).toEqual([{ v: 4 }]);
        expect(await c).toEqual([{ v: 4 }]);
    });

    it('passes errors on and does not cache them', async () => {
        let calls = 0;
        const shared = createSharedQuery(async () => {
            calls++;
            if (calls === 1) throw new Error('boom');
            return [{ v: 3 }];
        });
        await expect(shared.query('q', new AbortController().signal)).rejects.toThrow('boom');
        expect(await shared.query('q', new AbortController().signal)).toEqual([{ v: 3 }]);
    });
});
