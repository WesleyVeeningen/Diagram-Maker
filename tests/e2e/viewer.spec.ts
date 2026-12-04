// The read-only viewer end to end (#30): build a dashboard in the editor, export it with
// Share as a .dmwx, host it on another origin (with CORS), open the ?wb= link, and change a
// filter there. Values come from each chart's scene (window.__dmDashboard), so the test
// checks what the renderer drew; the expected numbers come from fixtures/expected.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../../src/ui/dashboard/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

const salesByRegion = new Map(
    (
        JSON.parse(
            readFileSync(
                path.resolve(import.meta.dirname, '../../fixtures/expected/sales-by-region.json'),
                'utf8',
            ),
        ) as { result: { region: string; sum_sales: number }[] }
    ).result.map((row) => [row.region, row.sum_sales]),
);
const regions = [...salesByRegion.keys()].sort();

// Region -> SUM(Sales) per chart on the page, by zone id. Null until every chart is ready.
async function chartValues(page: Page): Promise<Record<string, [string, number][]> | null> {
    return page.evaluate(() => {
        const hook = window.__dmDashboard;
        if (!hook || hook.zones.size === 0) return null;
        const out: Record<string, [string, number][]> = {};
        for (const [id, zone] of hook.zones) {
            const state = zone.state();
            const scene = zone.scene();
            if (state.phase !== 'ready' || !state.view || !scene) return null;
            const { input } = state.view;
            const axis = input.layout.axes[0]?.field ?? '';
            out[id] = scene.marks
                .map(
                    (mark) =>
                        [String(mark.key[0]), Number(input.rows[mark.row][axis])] as [
                            string,
                            number,
                        ],
                )
                .sort(([a], [b]) => a.localeCompare(b));
        }
        return out;
    });
}

// Waits until the one chart on the page shows `count` regions, and returns them
async function bars(page: Page, count: number): Promise<[string, number][]> {
    let values: [string, number][] = [];
    await expect
        .poll(async () => {
            const all = await chartValues(page);
            const charts = all ? Object.values(all) : [];
            if (charts.length !== 1) return -1;
            values = charts[0];
            return values.length;
        })
        .toBe(count);
    return values;
}

function expectRegions(values: [string, number][], wanted: string[]) {
    expect(values.map(([region]) => region)).toEqual(wanted);
    for (const [region, sales] of values) expect(sales).toBeCloseTo(salesByRegion.get(region)!, 6);
}

// Press on a dashboard pane entry, then move onto the canvas in steps, like a person
async function dragOnto(page: Page, from: Locator, to: { x: number; y: number }) {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + 16, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await expect(page.getByTestId('drop-indicator')).toBeVisible();
    await page.mouse.up();
    await expect(page.getByTestId('drop-indicator')).toHaveCount(0);
}

// Serves files from memory on another origin, with CORS, like a static host would
async function startHost(files: Record<string, Uint8Array>) {
    const server: Server = createServer((request, response) => {
        const file = files[new URL(request.url ?? '/', 'http://x').pathname];
        response.setHeader('Access-Control-Allow-Origin', '*');
        if (!file) {
            response.statusCode = 404;
            response.end('Not found');
            return;
        }
        response.setHeader('Content-Type', 'application/zip');
        response.end(Buffer.from(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: (name: string) => `http://127.0.0.1:${port}${name}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

// The .dmwx with its workbook.json claiming 600 MB once unpacked: a zip bomb's header
function asZipBomb(bytes: Uint8Array): Uint8Array {
    const out = bytes.slice();
    const view = new DataView(out.buffer);
    for (let i = 0; i + 46 <= out.length; i++) {
        if (view.getUint32(i, true) !== 0x02014b50) continue;
        const nameLength = view.getUint16(i + 28, true);
        if (Buffer.from(out.subarray(i + 46, i + 46 + nameLength)).toString() === 'workbook.json') {
            view.setUint32(i + 24, 600 * 1024 * 1024, true);
            return out;
        }
    }
    throw new Error('No workbook.json in the package');
}

// The editor part: a sheet with SUM(Sales) by Region and a Region filter, on a dashboard
// with that filter's card next to it. Returns the .dmwx Share exported and the spec link.
async function buildAndShare(page: Page) {
    await page.goto('/');
    await openOrders(page);
    await drag(page, page.getByTestId('field-region'), await endOf(page.getByTestId('shelf-rows')));
    await drag(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('shelf-columns')),
    );
    await drag(
        page,
        page.getByTestId('field-region'),
        await endOf(page.getByTestId('shelf-filters')),
    );
    await expect(page.getByTestId('filter')).toHaveCount(1);

    await page.getByTestId('new-dashboard').click();
    const canvas = page.getByTestId('dashboard-canvas');
    const box = (await canvas.boundingBox())!;
    await dragOnto(page, page.getByTestId('dash-sheet-sheet1'), {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    });
    await dragOnto(page, page.getByTestId('dash-object-filter'), {
        x: box.x + box.width - 30,
        y: box.y + box.height / 2,
    });

    await page.getByTestId('share').click();
    const dialog = page.getByTestId('share-dialog');
    await expect(dialog).toBeVisible();
    // orders.csv is the built-in sample, so the dialog offers a #spec= link straight away
    const specLink = await dialog.getByTestId('share-spec-link').inputValue();
    expect(specLink).toMatch(/\/#spec=[A-Za-z0-9_-]+$/);

    const downloading = page.waitForEvent('download');
    await dialog.getByTestId('share-download').click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('Dashboard 1.dmwx');
    const dmwx = new Uint8Array(readFileSync((await download.path())!));
    await expect(dialog.getByTestId('share-download-note')).toContainText('Saved Dashboard 1.dmwx');
    return { dmwx, specLink, dialog };
}

test('a dashboard shared as a .dmwx opens read-only, and its filter still works', async ({
    page,
    context,
}) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { dmwx, specLink, dialog } = await buildAndShare(page);

    const host = await startHost({ '/Sales.dmwx': dmwx });
    try {
        // Share builds the viewer link from the hosted address
        await dialog.getByTestId('share-url').fill(host.url('/Sales.dmwx'));
        const link = await dialog.getByTestId('share-viewer-link').inputValue();
        expect(new URL(link).searchParams.get('wb')).toBe(host.url('/Sales.dmwx'));

        const viewer = await context.newPage();
        await viewer.setViewportSize({ width: 1440, height: 900 });
        await viewer.goto(link);
        await expect(viewer.getByTestId('viewer')).toBeVisible({ timeout: 30_000 });
        await expect(viewer.getByTestId('viewer-title')).toHaveText('Sales');
        await expect(viewer.getByText('View only')).toBeVisible();

        // Read-only: no data pane, shelves, cards or pill menus
        for (const testId of [
            'data-pane',
            'shelf-rows',
            'shelf-columns',
            'shelf-filters',
            'pill',
        ]) {
            await expect(viewer.getByTestId(testId)).toHaveCount(0);
        }

        // The dashboard draws every region with the right sales
        await expect(viewer.getByTestId('viewer-dashboard')).toBeVisible();
        expectRegions(await bars(viewer, 4), regions);

        // The filter card on the dashboard: keep only East, and the bars follow
        const card = viewer.getByTestId('viewer-filter');
        await expect(card).toContainText('Region');
        await card.getByRole('button', { name: 'None' }).click();
        await card.getByRole('checkbox', { name: 'East' }).check();
        expectRegions(await bars(viewer, 1), ['East']);
        await card.getByRole('checkbox', { name: 'West' }).check();
        expectRegions(await bars(viewer, 2), ['East', 'West']);

        // Reset puts the workbook back the way the file has it
        await viewer.getByTestId('viewer-reset').click();
        expectRegions(await bars(viewer, 4), regions);
        await expect(viewer.getByTestId('viewer-reset')).toBeDisabled();

        // The sheet on its own tab, with its quick filter
        await viewer.getByRole('tab', { name: 'Sheet 1' }).click();
        await expect(viewer.getByTestId('viewer-dashboard')).toHaveCount(0);
        expectRegions(await bars(viewer, 4), regions);
        const quick = viewer.getByTestId('viewer-filter');
        await quick.getByRole('checkbox', { name: 'North' }).uncheck();
        expectRegions(
            await bars(viewer, 3),
            regions.filter((r) => r !== 'North'),
        );
        await viewer.screenshot({ path: test.info().outputPath('viewer-sheet.png') });
        await viewer.close();
    } finally {
        await host.close();
    }

    // The sample-data link holds the whole workbook and shows the same numbers
    const sample = await context.newPage();
    await sample.setViewportSize({ width: 1440, height: 900 });
    await sample.goto(specLink);
    await expect(sample.getByTestId('viewer-dashboard')).toBeVisible({ timeout: 30_000 });
    expectRegions(await bars(sample, 4), regions);
    await sample.close();
});

test('a zip bomb .dmwx is refused with a clear error', async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { dmwx } = await buildAndShare(page);
    const host = await startHost({ '/bomb.dmwx': asZipBomb(dmwx) });
    try {
        const viewer = await context.newPage();
        await viewer.goto(`/?wb=${encodeURIComponent(host.url('/bomb.dmwx'))}`);
        await expect(viewer.getByTestId('viewer-error')).toHaveText(
            /too large to open: it unpacks to more than 512 MB/,
            { timeout: 30_000 },
        );
        await expect(viewer.getByTestId('viewer')).toHaveCount(0);

        // A missing file says so too
        await viewer.goto(`/?wb=${encodeURIComponent(host.url('/gone.dmwx'))}`);
        await expect(viewer.getByTestId('viewer-error')).toHaveText(/said 404/);
    } finally {
        await host.close();
    }
});
