// A packaged workbook (.dmwx) round-trip with every request off our own origin blocked
// (#51): DuckDB's Parquet and JSON extensions must come from our build, not from
// extensions.duckdb.org. Runs both DuckDB builds, since each needs its own extension files.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startExportServer, type ExportServer } from './export-server.ts';

const DMWX_PAGE = 'tests/e2e/dmwx-page/index.html';
const fixture = (name: string) =>
    readFile(path.resolve(import.meta.dirname, '../../fixtures', name), 'utf8');

let server: ExportServer;
test.beforeAll(async () => {
    server = await startExportServer(DMWX_PAGE);
});
test.afterAll(async () => {
    await server?.close();
});

for (const bundle of ['eh', 'mvp'] as const) {
    test(`a .dmwx round-trip works offline (${bundle} build)`, async ({ page, context }) => {
        const origin = new URL(server.url).origin;
        const outside: string[] = [];
        // Context-wide, so requests from the DuckDB worker are caught as well
        await context.route('**/*', async (route) => {
            const url = route.request().url();
            if (new URL(url).origin === origin) return route.continue();
            outside.push(url);
            return route.abort('internetdisconnected');
        });
        const extensionRequests: string[] = [];
        context.on('request', (request) => {
            if (request.url().includes('duckdb_extension')) extensionRequests.push(request.url());
        });

        await page.goto(server.url);
        await page.locator('body[data-ready="true"]').waitFor({ state: 'attached' });
        const csv = await fixture('orders.csv');
        const json = JSON.stringify([
            { x: 1, y: 'a' },
            { x: 2, y: 'b' },
        ]);
        const result = await page.evaluate(([c, j, b]) => window.__dmwx.roundTrip(c, j, b), [
            csv,
            json,
            bundle,
        ] as const);

        expect(outside).toEqual([]);
        expect(result.format).toBe('parquet');
        expect(result.packedBytes).toBeGreaterThan(0);
        expect(result.before.n).toBe(50);
        expect(result.after).toEqual(result.before);
        expect(result.jsonRows).toBe(2);
        expect(result.loaded).toEqual(['json', 'parquet']);
        expect(result.repository).toBe(`${origin}/duckdb-extensions`);
        // Fetched from our own build, for this build's platform
        const platform = bundle === 'eh' ? 'wasm_eh' : 'wasm_mvp';
        for (const name of ['parquet', 'json']) {
            expect(extensionRequests).toContainEqual(
                expect.stringMatching(
                    new RegExp(
                        `^${origin}/duckdb-extensions/v[\\d.]+/${platform}/${name}\\.duckdb_extension\\.wasm$`,
                    ),
                ),
            );
        }
    });
}
