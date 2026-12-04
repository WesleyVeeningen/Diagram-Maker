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
