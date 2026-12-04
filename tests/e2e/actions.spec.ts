// Dashboard actions end to end (#28): two sheets on a dashboard and a filter action from
// one to the other. Clicking a bar filters the other sheet to that region; clearing the
// selection brings every category back. Once in the editor (the action made in the
// actions dialog), once in the read-only viewer from a ?wb= link. Values come from each
// chart's scene (window.__dmDashboard); the expected numbers from fixtures/expected.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../../src/ui/dashboard/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

const byRegionCategory = (
    JSON.parse(
        readFileSync(
            path.resolve(
                import.meta.dirname,
                '../../fixtures/expected/sales-profit-by-region-category.json',
            ),
            'utf8',
        ),
    ) as { result: { region: string; category: string; sum_sales: number }[] }
).result;

// Category → SUM(Sales), over the regions given (all of them when none)
function categorySales(region?: string): [string, number][] {
    const out = new Map<string, number>();
    for (const row of byRegionCategory) {
        if (region && row.region !== region) continue;
        out.set(row.category, (out.get(row.category) ?? 0) + row.sum_sales);
    }
    return [...out].sort(([a], [b]) => a.localeCompare(b));
}

// First dimension → measure for every mark a sheet drew. Null until it's ready.
async function sheetValues(page: Page, sheetId: string): Promise<[string, number][] | null> {
    return page.evaluate((sheetId) => {
        const zone = [...(window.__dmDashboard?.zones.values() ?? [])].find(
            (z) => z.sheetId === sheetId,
        );
        const state = zone?.state();
        const scene = zone?.scene();
        if (!zone || !state || state.phase !== 'ready' || !state.view || !scene) return null;
        const { input } = state.view;
        const axis = input.layout.axes.find(
            (a) => typeof input.rows[0]?.[a.field] === 'number',
        )?.field;
        if (!axis) return null;
        return scene.marks
            .map((mark) => [String(mark.key[0]), Number(input.rows[mark.row][axis])])
            .sort(([a], [b]) => String(a).localeCompare(String(b))) as [string, number][];
    }, sheetId);
}

// Waits until the sheet shows exactly these marks and values (to the cent)
async function expectSheet(page: Page, sheetId: string, wanted: [string, number][]) {
    const cents = (values: [string, number][]) =>
        values.map(([k, v]) => [k, Math.round(v * 100) / 100]);
    await expect
        .poll(async () => cents((await sheetValues(page, sheetId)) ?? []))
        .toEqual(cents(wanted));
}

// The selected marks' keys on a sheet's chart in the editor
async function selectionOf(page: Page, sheetId: string) {
    return page.evaluate((sheetId) => {
        const zone = [...(window.__dmDashboard?.zones.values() ?? [])].find(
            (z) => z.sheetId === sheetId,
        );
        return zone?.selection?.() ?? null;
    }, sheetId);
}

// Clicks the bar of `value` in a sheet's chart, where the scene says it is
async function clickMark(page: Page, chart: Locator, sheetId: string, value: string) {
    const bounds = await page.evaluate(
        ({ sheetId, value }) => {
            const zone = [...(window.__dmDashboard?.zones.values() ?? [])].find(
                (z) => z.sheetId === sheetId,
            );
            return zone?.scene()?.marks.find((m) => m.key[0] === value)?.bounds ?? null;
        },
        { sheetId, value },
    );
    expect(bounds).not.toBeNull();
    const box = (await chart.locator('canvas').boundingBox())!;
    await page.mouse.click(
        box.x + bounds!.x + bounds!.width / 2,
        box.y + bounds!.y + bounds!.height / 2,
    );
}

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

// Sheet 1: SUM(Sales) by Region. Sheet 2: SUM(Sales) by Category. Both on a dashboard.
// With colorByRegion, Sheet 2 also has Region on Color: one bar part per region.
async function buildDashboard(page: Page, colorByRegion = false) {
    await page.goto('/');
    await openOrders(page);
    const rows = page.getByTestId('shelf-rows');
    const columns = page.getByTestId('shelf-columns');
    await drag(page, page.getByTestId('field-region'), await endOf(rows));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns));
    await page.getByRole('button', { name: 'Add sheet' }).click();
    await expect(page.locator('#tab-sheet2')).toHaveAttribute('aria-selected', 'true');
    await drag(page, page.getByTestId('field-category'), await endOf(rows));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns));
    if (colorByRegion)
        await drag(
            page,
            page.getByTestId('field-region'),
            await endOf(page.getByTestId('encoding-color')),
        );

    await page.getByTestId('new-dashboard').click();
    const canvas = page.getByTestId('dashboard-canvas');
    const box = (await canvas.boundingBox())!;
    await dragOnto(page, page.getByTestId('dash-sheet-sheet1'), {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    });
    await dragOnto(page, page.getByTestId('dash-sheet-sheet2'), {
        x: box.x + box.width - 20,
        y: box.y + box.height / 2,
    });
    if (!colorByRegion) await expectSheet(page, 'sheet2', categorySales());
}

// The keys a highlight action lights up on a sheet's chart in the editor
async function highlightOf(page: Page, sheetId: string) {
    return page.evaluate((sheetId) => {
        const zone = [...(window.__dmDashboard?.zones.values() ?? [])].find(
            (z) => z.sheetId === sheetId,
        );
        const keys = zone?.highlight?.() ?? [];
        return keys.map((key) => key.map(String)).sort();
    }, sheetId);
}

test('a filter action: clicking a region filters the other sheet, clearing brings it back', async ({
    page,
}) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await buildDashboard(page);

    // Add a filter action in the actions dialog: Sheet 1 → Sheet 2, show all on clear
    await page.getByTestId('add-action').selectOption('filter');
    const dialog = page.getByTestId('action-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Source sheets' })).toBeVisible();
    await expect(
        dialog
            .getByRole('group', { name: 'Source sheets' })
            .getByRole('checkbox', { name: 'Sheet 1' }),
    ).toBeChecked();
    await expect(
        dialog
            .getByRole('group', { name: 'Target sheets' })
            .getByRole('checkbox', { name: 'Sheet 2' }),
    ).toBeChecked();
    await dialog.getByRole('radio', { name: 'Show all' }).click();
    await dialog.screenshot({ path: test.info().outputPath('action-dialog.png') });
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('action-list')).toContainText('Filter 1');

    // Click the North bar: Sheet 2 shows North's categories only
    const regions = page.getByRole('group', { name: 'Sheet 1 chart' });
    await clickMark(page, regions, 'sheet1', 'North');
    await expectSheet(page, 'sheet2', categorySales('North'));
    // Another bar replaces the filter
    await clickMark(page, regions, 'sheet1', 'West');
    await expectSheet(page, 'sheet2', categorySales('West'));

    // Escape clears the selection: every category is back
    await page.keyboard.press('Escape');
    await expectSheet(page, 'sheet2', categorySales());

    // The action filters were undo steps: undo goes back to West, then North, and the
    // selection on Sheet 1 follows what the filter stands for
    await page.keyboard.press('ControlOrMeta+z');
    await expectSheet(page, 'sheet2', categorySales('West'));
    await expect.poll(() => selectionOf(page, 'sheet1')).toEqual([['West']]);
    await page.keyboard.press('ControlOrMeta+z');
    await expectSheet(page, 'sheet2', categorySales('North'));
    await expect.poll(() => selectionOf(page, 'sheet1')).toEqual([['North']]);

    // So clearing still works after an undo
    await regions.focus();
    await page.keyboard.press('Escape');
    await expectSheet(page, 'sheet2', categorySales());
    await expect.poll(() => selectionOf(page, 'sheet1')).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('filter-action.png') });
});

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

test('the viewer runs the filter action from a ?wb= link', async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await buildDashboard(page);

    // "Use as filter" on the Sheet 1 tile makes the filter action
    const tiles = await page.evaluate(() =>
        window.__dmDashboard!.layout()!.zones.map((z) => ({
            id: z.nodeId,
            sheetId: z.item.kind === 'sheet' ? z.item.sheetId : '',
        })),
    );
    const tile = tiles.find((t) => t.sheetId === 'sheet1')!;
    await page.getByTestId(`zone-${tile.id}`).click({ position: { x: 8, y: 8 } });
    await page.getByTestId('use-as-filter').check();
    await expect(page.getByTestId('action-list')).toContainText('Filter from Sheet 1');

    // Share as a .dmwx and host it elsewhere
    await page.getByTestId('share').click();
    const share = page.getByTestId('share-dialog');
    const downloading = page.waitForEvent('download');
    await share.getByTestId('share-download').click();
    const dmwx = new Uint8Array(readFileSync((await (await downloading).path())!));
    const host = await startHost({ '/Actions.dmwx': dmwx });
    try {
        const viewer = await context.newPage();
        await viewer.setViewportSize({ width: 1440, height: 900 });
        await viewer.goto(`/?wb=${encodeURIComponent(host.url('/Actions.dmwx'))}`);
        await expect(viewer.getByTestId('viewer-dashboard')).toBeVisible({ timeout: 30_000 });
        await expectSheet(viewer, 'sheet2', categorySales());

        const regions = viewer.getByRole('group', { name: 'Sheet 1 chart' });
        await clickMark(viewer, regions, 'sheet1', 'East');
        await expectSheet(viewer, 'sheet2', categorySales('East'));

        // Clearing the selection shows every category again
        await viewer.keyboard.press('Escape');
        await expectSheet(viewer, 'sheet2', categorySales());
        await viewer.close();
    } finally {
        await host.close();
    }
});

test('a highlight action: hovering a region picks out its marks on the other sheet', async ({
    page,
}) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await buildDashboard(page, true);

    // Highlight, run on hover, from Sheet 1 to Sheet 2 (the dialog's defaults)
    await page.getByTestId('add-action').selectOption('highlight');
    const dialog = page.getByTestId('action-dialog');
    await expect(dialog.getByRole('radio', { name: 'Hover' })).toHaveAttribute(
        'aria-checked',
        'true',
    );
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByTestId('action-list')).toContainText('Highlight 1');

    // Every category's North part stands out on Sheet 2, nothing is filtered away
    const northParts = categorySales('North')
        .map(([category]) => [category, 'North'])
        .sort();
    const regions = page.getByRole('group', { name: 'Sheet 1 chart' });
    await expect.poll(() => sheetValues(page, 'sheet1')).not.toBeNull();
    const bounds = await page.evaluate(() => {
        const zone = [...window.__dmDashboard!.zones.values()].find((z) => z.sheetId === 'sheet1');
        return zone!.scene()!.marks.find((m) => m.key[0] === 'North')!.bounds;
    });
    const box = (await regions.locator('canvas').boundingBox())!;
    await page.evaluate(() => {
        (window as unknown as { __before: unknown }).__before =
            window.__dmEditor!.getState().workbook;
    });
    await page.mouse.move(
        box.x + bounds.x + bounds.width / 2,
        box.y + bounds.y + bounds.height / 2,
        {
            steps: 4,
        },
    );
    await expect.poll(() => highlightOf(page, 'sheet2')).toEqual(northParts);
    const marks = await page.evaluate(
        () =>
            [...window.__dmDashboard!.zones.values()].find((z) => z.sheetId === 'sheet2')!.scene()!
                .marks.length,
    );
    expect(marks).toBe(byRegionCategory.length);
    // Highlighting is no edit: the workbook is the very same object
    expect(
        await page.evaluate(
            () =>
                window.__dmEditor!.getState().workbook ===
                (window as unknown as { __before: unknown }).__before,
        ),
    ).toBe(true);

    // Pointer off the marks: nothing highlighted
    await page.mouse.move(box.x - 100, box.y + 10);
    await expect.poll(() => highlightOf(page, 'sheet2')).toEqual([]);
});
