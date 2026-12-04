// @vitest-environment node
import { readFileSync } from 'node:fs';
import { exportParquet, loadDataSource, type QueryEngine } from '../data/index.ts';
import { createNodeEngine } from '../data/nodeEngine.ts';
import { examples, type Workbook } from '../spec/index.ts';
import { rowsFromResult } from '../ui/canvas/rows.ts';
import { packWorkbook } from '../workbook/index.ts';
import { encodeSpec } from './link.ts';
import { openViewerWorkbook, readCapped, titleFromUrl, type OpenDeps } from './load.ts';
import { withEmbeddedData } from './model.ts';

const ordersCsv = readFileSync(new URL('../../fixtures/orders.csv', import.meta.url));
const dashboardWorkbook = examples[examples.length - 1].workbook;
const page = 'https://maker.example/';

let editor: QueryEngine;
beforeAll(async () => {
    editor = await createNodeEngine();
});
afterAll(async () => {
    await editor?.close();
});

// A fetch that serves fixed bytes at one URL
function serve(url: string, bytes: Uint8Array, headers: Record<string, string> = {}) {
    return (async (input: RequestInfo | URL) => {
        if (String(input) !== url) return new Response('nope', { status: 404 });
        return new Response(bytes as BlobPart, { headers });
    }) as typeof fetch;
}

// A viewer of its own: a fresh engine per test, like a fresh page
async function openWith(source: Parameters<typeof openViewerWorkbook>[0], deps: Partial<OpenDeps>) {
    const engine = await createNodeEngine();
    const result = await openViewerWorkbook(source, { engine: async () => engine, page, ...deps });
    return { engine, result };
}

async function packedOrders(): Promise<Uint8Array> {
    const dataSource = await loadDataSource(editor, {
        name: 'orders.csv',
        bytes: new Uint8Array(ordersCsv),
    });
    const workbook: Workbook = {
        ...dashboardWorkbook,
        dataSources: [{ ...dashboardWorkbook.dataSources[0], fields: dataSource.fields }],
    };
    return packWorkbook(withEmbeddedData(workbook), (id) => exportParquet(editor, id));
}

describe('readCapped', () => {
    it('reads a body under the cap', async () => {
        const bytes = await readCapped(new Response(new Uint8Array(10)), 100);
        expect(bytes.byteLength).toBe(10);
    });

    it('refuses a declared length over the cap without reading', async () => {
        const response = new Response(new Uint8Array(10), { headers: { 'content-length': '999' } });
        await expect(readCapped(response, 100)).rejects.toThrow(/too large to open/);
    });

    it('refuses a body that runs past the cap while streaming', async () => {
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.enqueue(new Uint8Array(64));
            },
        });
        await expect(readCapped(new Response(stream), 1000)).rejects.toThrow(/too large/);
    });
});

describe('titleFromUrl', () => {
    it('is the file name without .dmwx', () => {
        expect(titleFromUrl('https://h/files/Sales%20overview.dmwx')).toBe('Sales overview');
        expect(titleFromUrl('https://h/')).toBe('Shared workbook');
    });
});

// Each case boots fresh DuckDB engines like a fresh page would (one per open, and
// openViewerWorkbook starts it alongside the download). That's about 1.5 s apiece on a
// shared CI runner, so four in one case runs past Vitest's 5 s default.
describe('openViewerWorkbook', { timeout: 30_000 }, () => {
    it('opens a hosted .dmwx and loads its data into DuckDB', async () => {
        const url = 'https://files.example/Sales.dmwx';
        const { engine, result } = await openWith(
            { kind: 'url', url },
            { fetch: serve(url, await packedOrders()) },
        );
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.title).toBe('Sales');
        expect(result.value.workbook.dashboards).toHaveLength(1);
        const rows = rowsFromResult(await engine.run('SELECT count(*) AS n FROM dsv_orders'));
        expect(Number(rows[0].n)).toBe(50);
        await engine.close();
    });

    it('says what went wrong for a 404, a refused URL and a non-workbook', async () => {
        const url = 'https://files.example/a.dmwx';
        const missing = await openWith(
            { kind: 'url', url },
            { fetch: serve('x', new Uint8Array()) },
        );
        expect(missing.result).toEqual({ ok: false, error: expect.stringMatching(/said 404/) });

        const refused = await openWith({ kind: 'url', url: 'javascript:alert(1)' }, {});
        expect(refused.result).toEqual({
            ok: false,
            error: expect.stringMatching(/doesn’t point at a workbook/),
        });

        const notZip = await openWith(
            { kind: 'url', url },
            { fetch: serve(url, new TextEncoder().encode('<html>')) },
        );
        expect(notZip.result).toEqual({ ok: false, error: expect.stringMatching(/valid zip/) });

        const offline = await openWith(
            { kind: 'url', url },
            {
                fetch: (async () => {
                    throw new TypeError('Failed to fetch');
                }) as typeof fetch,
            },
        );
        expect(offline.result).toEqual({ ok: false, error: expect.stringMatching(/CORS/) });
        for (const r of [missing, refused, notZip, offline]) await r.engine.close();
    });

    it('refuses a download larger than the cap', async () => {
        const url = 'https://files.example/a.dmwx';
        const { engine, result } = await openWith(
            { kind: 'url', url },
            { fetch: serve(url, new Uint8Array(4096)), maxBytes: 1024 },
        );
        expect(result).toEqual({ ok: false, error: expect.stringMatching(/too large to open/) });
        await engine.close();
    });

    it('opens a #spec= link on the sample data', async () => {
        const { engine, result } = await openWith(
            { kind: 'spec', text: encodeSpec(dashboardWorkbook) },
            {},
        );
        expect(result.ok && result.value.workbook).toEqual(dashboardWorkbook);
        const rows = rowsFromResult(await engine.run('SELECT sum(sales) AS s FROM dsv_orders'));
        expect(Number(rows[0].s)).toBeGreaterThan(0);
        await engine.close();
    });

    it('refuses a #spec= link on other data', async () => {
        const other: Workbook = {
            ...dashboardWorkbook,
            dataSources: [
                {
                    ...dashboardWorkbook.dataSources[0],
                    name: 'My sales',
                    connection: {
                        kind: 'file',
                        fileName: 'mine.csv',
                        format: 'csv',
                        embedded: false,
                    },
                },
            ],
        };
        const { engine, result } = await openWith({ kind: 'spec', text: encodeSpec(other) }, {});
        expect(result).toEqual({
            ok: false,
            error: expect.stringMatching(/only works for the sample data.*"My sales".*\.dmwx/),
        });
        await engine.close();
    });
});
