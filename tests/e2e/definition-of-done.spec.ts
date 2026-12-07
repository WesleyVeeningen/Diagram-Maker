/// <reference lib="dom" />
// The v1 definition of done (#31, epic #1), through the real UI the way a new user works:
// open orders.csv, build sales by region by month split by category, filter out a category,
// make Profit Ratio in the calc editor, put both sheets on a dashboard with a filter action,
// then save as .dmw and .dmwx and reopen both in a fresh page. A second test times a simple
// aggregate on 1,000,000 rows.
//
// What the charts drew comes from the renderer's scenes (window.__dmView, __dmDashboard).
// The numbers they must show are computed here from the CSV itself, not by the app.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Workbook } from '../../src/spec/index.ts';
import type {} from '../../src/ui/canvas/testHook.ts';
import type {} from '../../src/ui/dashboard/testHook.ts';
import { withEmbeddedData } from '../../src/viewer/model.ts';
import { unpackWorkbook } from '../../src/workbook/index.ts';
import { drag, dragTo, endOf, openOrders, ordersCsv, settle } from './editor-helpers.ts';

// ---- The right answers, straight from the CSV ----

// One CSV line into fields: "quoted, values" and "" escapes
function splitCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (quoted) {
            if (char === '"' && line[i + 1] === '"') {
                current += '"';
                i++;
            } else if (char === '"') quoted = false;
            else current += char;
        } else if (char === '"') quoted = true;
        else if (char === ',') {
            fields.push(current);
            current = '';
        } else current += char;
    }
    fields.push(current);
    return fields;
}

interface Order {
    region: string;
    category: string;
    // yyyy-mm-01, the month the order falls in
    month: string;
    sales: number;
    // Empty in the file is null: SUM skips it
    profit: number | null;
}

function readOrders(file: string): Order[] {
    const [header, ...lines] = readFileSync(file, 'utf8').split('\n');
    const at = Object.fromEntries(splitCsvLine(header).map((name, i) => [name, i]));
    return lines
        .filter((line) => line !== '')
        .map((line) => {
            const fields = splitCsvLine(line);
            return {
                region: fields[at.region],
                category: fields[at.category],
                month: `${fields[at.order_date].slice(0, 7)}-01`,
                sales: Number(fields[at.sales]),
                profit: fields[at.profit] === '' ? null : Number(fields[at.profit]),
            };
        });
}

// A mark's key, whatever order the dimensions are in: its values sorted and joined
const keyOf = (values: unknown[]) => values.map(String).sort().join(' | ');

// SUM(Sales) per (region, category, month), for the orders kept
function salesByRegionCategoryMonth(orders: Order[], keep: (order: Order) => boolean = () => true) {
    const out = new Map<string, number>();
    for (const order of orders.filter(keep)) {
        const key = keyOf([order.region, order.category, order.month]);
        out.set(key, (out.get(key) ?? 0) + order.sales);
    }
    return out;
}

// SUM(Profit) / SUM(Sales) per region
function profitRatioByRegion(orders: Order[]) {
    const sums = new Map<string, { profit: number; sales: number }>();
    for (const order of orders) {
        const sum = sums.get(order.region) ?? { profit: 0, sales: 0 };
        sum.profit += order.profit ?? 0;
        sum.sales += order.sales;
        sums.set(order.region, sum);
    }
    return new Map([...sums].map(([region, sum]) => [keyOf([region]), sum.profit / sum.sales]));
}

// ---- What the renderer drew ----

// Mark key -> measure value, for every mark a chart drew. Null until it's ready.
type Drawn = Record<string, number>;

// The worksheet on screen (window.__dmView)
async function sheetMarks(page: Page): Promise<Drawn | null> {
    return page.evaluate(() => {
        const state = window.__dmView?.state();
        const scene = window.__dmView?.scene();
        if (!state?.view || !scene || state.phase !== 'ready') return null;
        const { input } = state.view;
        const axis = input.layout.axes.find((a) => typeof input.rows[0]?.[a.field] === 'number');
        if (!axis) return null;
        return Object.fromEntries(
            scene.marks.map((mark) => [
                mark.key.map(String).sort().join(' | '),
                Number(input.rows[mark.row][axis.field]),
            ]),
        );
    });
}

// Every chart on the dashboard on screen, by sheet id. Null until each one is ready.
async function dashboardMarks(page: Page): Promise<Record<string, Drawn> | null> {
    return page.evaluate(() => {
        const hook = window.__dmDashboard;
        if (!hook || hook.zones.size === 0) return null;
        const out: Record<string, Record<string, number>> = {};
        for (const zone of hook.zones.values()) {
            const state = zone.state();
            const scene = zone.scene();
            if (state.phase !== 'ready' || !state.view || !scene) return null;
            const { input } = state.view;
            const axis = input.layout.axes.find(
                (a) => typeof input.rows[0]?.[a.field] === 'number',
            );
            if (!axis) return null;
            out[zone.sheetId] = Object.fromEntries(
                scene.marks.map((mark) => [
                    mark.key.map(String).sort().join(' | '),
                    Number(input.rows[mark.row][axis.field]),
                ]),
            );
        }
        return out;
    });
}

// Rounded, so values that differ only past the last digit compare equal
function rounded(drawn: Drawn | Map<string, number>, digits: number): Record<string, number> {
    const entries = drawn instanceof Map ? [...drawn] : Object.entries(drawn);
    const scale = 10 ** digits;
    return Object.fromEntries(
        entries
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [key, Math.round(value * scale) / scale]),
    );
}

// Waits until the worksheet draws exactly these marks and values
async function expectSheet(page: Page, wanted: Map<string, number>, digits: number) {
    await expect
        .poll(async () => rounded((await sheetMarks(page)) ?? {}, digits), { timeout: 15_000 })
        .toEqual(rounded(wanted, digits));
}

// Waits until one sheet's chart on the dashboard draws exactly these marks and values
async function expectZone(
    page: Page,
    sheetId: string,
    wanted: Map<string, number>,
    digits: number,
) {
    await expect
        .poll(async () => rounded((await dashboardMarks(page))?.[sheetId] ?? {}, digits), {
            timeout: 15_000,
        })
        .toEqual(rounded(wanted, digits));
}

// Waits until every chart on the dashboard is drawn, and returns what they show
async function drawnDashboard(page: Page, charts: number) {
    let drawn: Record<string, Drawn> | null = null;
    await expect
        .poll(
            async () => {
                drawn = await dashboardMarks(page);
                return drawn ? Object.keys(drawn).length : -1;
            },
            { timeout: 30_000 },
        )
        .toBe(charts);
    return drawn! as Record<string, Drawn>;
}

// ---- UI steps ----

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

// Clicks the mark with this key on a sheet's chart on the dashboard, where the scene put it
async function clickMark(page: Page, sheetName: string, sheetId: string, key: string) {
    const bounds = await page.evaluate(
        ({ sheetId, key }) => {
            const zone = [...(window.__dmDashboard?.zones.values() ?? [])].find(
                (z) => z.sheetId === sheetId,
            );
            return zone?.scene()?.marks.find((m) => m.key.map(String).join() === key)?.bounds;
        },
        { sheetId, key },
    );
    expect(bounds, `mark ${key} on ${sheetName}`).toBeTruthy();
    const chart = page.getByRole('group', { name: `${sheetName} chart` });
    const box = (await chart.locator('canvas').boundingBox())!;
    await page.mouse.click(
        box.x + bounds!.x + bounds!.width / 2,
        box.y + bounds!.y + bounds!.height / 2,
    );
}

const workbookOf = (page: Page) =>
    page.evaluate(() => window.__dmEditor!.getState().workbook as unknown as Workbook);

test('v1: a new user builds, filters, calculates, makes a dashboard, saves and reopens', async ({
    page,
    context,
}) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const orders = readOrders(ordersCsv);
    const rows = page.getByTestId('shelf-rows');
    const columns = page.getByTestId('shelf-columns');

    // 1. Open orders.csv with the file picker
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await openOrders(page);

    // 2. Sales by region by month: Region and SUM(Sales) on Rows, MONTH(Order Date) on
    // Columns, Category on Color
    await drag(page, page.getByTestId('field-region'), await endOf(rows));
    await drag(page, page.getByTestId('field-order_date'), await endOf(columns));
    await expect(columns.getByTestId('pill')).toHaveText(['YEAR(Order Date)']);
    // A year header reads 2023, never 2,023
    await expect
        .poll(() =>
            page.evaluate(() => {
                const scene = window.__dmView?.scene();
                if (window.__dmView?.state().phase !== 'ready' || !scene) return null;
                return scene.over.flatMap((shape) => (shape.type === 'text' ? [shape.text] : []));
            }),
        )
        .toEqual(expect.arrayContaining(['2023', '2024']));
    await columns.getByTestId('pill').click();
    await page
        .getByRole('menu', { name: 'YEAR(Order Date) options' })
        .getByRole('group', { name: 'Date value' })
        .getByRole('menuitemradio', { name: 'Month' })
        .click();
    await expect(columns.getByTestId('pill')).toHaveText(['MONTH(Order Date)']);
    await drag(page, page.getByTestId('field-sales'), await endOf(rows));
    await drag(
        page,
        page.getByTestId('field-category'),
        await endOf(page.getByTestId('encoding-color')),
    );
    await expect(rows.getByTestId('pill')).toHaveText(['Region', 'SUM(Sales)']);
    await expectSheet(page, salesByRegionCategoryMonth(orders), 2);

    // 3. A quick filter on Category that leaves Technology out
    await drag(
        page,
        page.getByTestId('field-category'),
        await endOf(page.getByTestId('shelf-filters')),
    );
    const categoryCard = page.getByTestId('quick-filter').filter({ hasText: 'Category' });
    await categoryCard.getByRole('checkbox', { name: 'Technology' }).uncheck();
    const noTechnology = (order: Order) => order.category !== 'Technology';
    await expectSheet(page, salesByRegionCategoryMonth(orders, noTechnology), 2);
    await page.screenshot({ path: test.info().outputPath('1-sales-by-region-by-month.png') });

    // 4. Profit Ratio in the calc editor, on a second sheet by region
    await page.getByTestId('create-calc').click();
    await page.getByTestId('calc-name').fill('Profit Ratio');
    await page.getByTestId('calc-formula').fill('SUM([Profit]) / SUM([Sales])');
    await expect(page.getByTestId('calc-status')).toHaveText('Valid · aggregate float measure');
    await page.getByTestId('calc-save').click();
    await expect(page.getByTestId('calc-editor')).toHaveCount(0);
    const profitRatio = page.getByTestId('data-pane').getByLabel('Profit Ratio, measure');

    await page.getByRole('button', { name: 'Add sheet' }).click();
    await expect(page.locator('#tab-sheet2')).toHaveAttribute('aria-selected', 'true');
    await drag(page, page.getByTestId('field-region'), await endOf(rows));
    await drag(page, profitRatio, await endOf(columns));
    await expect(columns.getByTestId('pill')).toHaveText(['AGG(Profit Ratio)']);
    await expectSheet(page, profitRatioByRegion(orders), 6);

    // 5. Both sheets on a dashboard, and a filter action from Sheet 2 to Sheet 1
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
    await drawnDashboard(page, 2);

    await page.getByTestId('add-action').selectOption('filter');
    const dialog = page.getByTestId('action-dialog');
    const sources = dialog.getByRole('group', { name: 'Source sheets' });
    const targets = dialog.getByRole('group', { name: 'Target sheets' });
    await sources.getByRole('checkbox', { name: 'Sheet 2' }).check();
    await sources.getByRole('checkbox', { name: 'Sheet 1' }).uncheck();
    await targets.getByRole('checkbox', { name: 'Sheet 1' }).check();
    await targets.getByRole('checkbox', { name: 'Sheet 2' }).uncheck();
    await dialog.getByRole('radio', { name: 'Show all' }).click();
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(dialog).toHaveCount(0);

    // Clicking West on Sheet 2 leaves only West on Sheet 1, still without Technology
    await expectZone(page, 'sheet1', salesByRegionCategoryMonth(orders, noTechnology), 2);
    await clickMark(page, 'Sheet 2', 'sheet2', 'West');
    const westOnly = (order: Order) => noTechnology(order) && order.region === 'West';
    await expectZone(page, 'sheet1', salesByRegionCategoryMonth(orders, westOnly), 2);
    await expectZone(page, 'sheet2', profitRatioByRegion(orders), 6);
    await page.screenshot({ path: test.info().outputPath('2-dashboard-filter-action.png') });

    const workbook = await workbookOf(page);
    const drawn = await drawnDashboard(page, 2);

    // 6a. Save as .dmw, reopen it in a fresh page: the same spec, the same marks
    const savingDmw = page.waitForEvent('download');
    await page.getByTestId('save-workbook').click();
    const dmw = await savingDmw;
    expect(dmw.suggestedFilename()).toBe('Dashboard 1.dmw');
    const dmwText = readFileSync((await dmw.path())!, 'utf8');

    const reopened = await context.newPage();
    await reopened.setViewportSize({ width: 1440, height: 900 });
    await reopened.goto('/');
    await openOrders(reopened);
    await reopened.getByTestId('open-workbook-input').setInputFiles({
        name: 'Dashboard 1.dmw',
        mimeType: 'application/json',
        buffer: Buffer.from(dmwText),
    });
    await expect(reopened.locator('#tab-dashboard1')).toBeVisible();
    expect(await workbookOf(reopened)).toEqual(workbook);
    await reopened.locator('#tab-dashboard1').click();
    expect(await drawnDashboard(reopened, 2)).toEqual(drawn);
    await reopened.close();

    // 6b. Share as .dmwx, open its viewer link in a fresh page: the same spec, the same marks
    await page.getByTestId('share').click();
    const share = page.getByTestId('share-dialog');
    const savingDmwx = page.waitForEvent('download');
    await share.getByTestId('share-download').click();
    const dmwx = await savingDmwx;
    expect(dmwx.suggestedFilename()).toBe('Dashboard 1.dmwx');
    const dmwxBytes = new Uint8Array(readFileSync((await dmwx.path())!));

    // The viewer runs this same unpack; the package carries its data, so only that changes
    const unpacked = unpackWorkbook(dmwxBytes);
    if (!unpacked.ok)
        throw new Error(`The .dmwx doesn't open: ${unpacked.diagnostics[0]?.message}`);
    expect(unpacked.value.workbook).toEqual(withEmbeddedData(workbook));

    const origin = new URL(page.url()).origin;
    await context.route(`${origin}/saved/Dashboard.dmwx`, (route) =>
        route.fulfill({ body: Buffer.from(dmwxBytes), contentType: 'application/zip' }),
    );
    const viewer = await context.newPage();
    await viewer.setViewportSize({ width: 1440, height: 900 });
    await viewer.goto(`/?wb=${encodeURIComponent(`${origin}/saved/Dashboard.dmwx`)}`);
    await expect(viewer.getByTestId('viewer')).toBeVisible({ timeout: 30_000 });
    await viewer.getByRole('tab', { name: 'Dashboard 1' }).click();
    await expect(viewer.getByTestId('viewer-dashboard')).toBeVisible();
    expect(await drawnDashboard(viewer, 2)).toEqual(drawn);
    await viewer.screenshot({ path: test.info().outputPath('3-viewer.png') });
    await viewer.close();
});

// Drop to drawn chart on 1M rows, everywhere including CI
const RENDER_BUDGET_MS = 1_000;

test('1M rows: Region × SUM(Sales) draws in under 1 s after the drop', async ({ page }, info) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const dir = mkdtempSync(path.join(tmpdir(), 'dm-1m-'));
    try {
        // A seeded 1,000,000-row orders file in a temp dir, never committed
        const csv = path.join(dir, 'orders-1m.csv');
        const generator = path.resolve(
            import.meta.dirname,
            '../../fixtures/scripts/generate-orders.js',
        );
        execFileSync(process.execPath, [generator, '1000000', csv]);

        // The right answer: SUM(Sales) per region, from the file
        const truth = new Map<string, number>();
        for (const order of readOrders(csv)) {
            truth.set(order.region, (truth.get(order.region) ?? 0) + order.sales);
        }

        // Ingest, reported on its own: from choosing the file to its fields in the data pane
        await page.goto('/');
        const opening = Date.now();
        await page.getByTestId('open-file-input').setInputFiles(csv);
        await expect(page.getByTestId('field-region')).toBeVisible({ timeout: 240_000 });
        const ingestMs = Date.now() - opening;

        await drag(
            page,
            page.getByTestId('field-region'),
            await endOf(page.getByTestId('shelf-rows')),
        );
        // Region alone: its four headers, from a query that already read the table once
        await page.waitForFunction(() => {
            const state = window.__dmView?.state();
            return state?.phase === 'ready' && window.__dmView?.scene()?.marks.length === 4;
        });

        // Time in the page, from the pointer release that drops SUM(Sales) on Columns to the
        // first frame after the bar chart's scene is built
        await dragTo(
            page,
            page.getByTestId('field-sales'),
            await endOf(page.getByTestId('shelf-columns')),
            false,
        );
        await page.evaluate(() => {
            const timed = window as unknown as { __dodRender?: Promise<number> };
            timed.__dodRender = new Promise<number>((resolve) => {
                let dropped = 0;
                const drawn = () => {
                    const state = window.__dmView?.state();
                    const scene = window.__dmView?.scene();
                    if (state?.phase === 'ready' && scene?.markType === 'bar') {
                        requestAnimationFrame(() => resolve(performance.now() - dropped));
                    } else requestAnimationFrame(drawn);
                };
                window.addEventListener(
                    'pointerup',
                    () => {
                        dropped = performance.now();
                        drawn();
                    },
                    { capture: true, once: true },
                );
            });
        });
        await settle(page);
        const renderMs = await page.evaluate(
            () => (window as unknown as { __dodRender: Promise<number> }).__dodRender,
        );

        // The bars hold the right sums
        const bars = (await sheetMarks(page))!;
        expect(Object.keys(bars).sort()).toEqual([...truth.keys()].sort());
        for (const [region, sales] of truth) {
            expect(Math.abs(bars[region] - sales) / sales).toBeLessThan(1e-9);
        }

        const timings = {
            rows: 1_000_000,
            ingestMs,
            renderMs: Math.round(renderMs),
            budgetMs: RENDER_BUDGET_MS,
        };
        console.log('1M rows:', JSON.stringify(timings));
        info.annotations.push({ type: '1M rows', description: JSON.stringify(timings) });
        await info.attach('timings.json', {
            body: JSON.stringify(timings, null, 2),
            contentType: 'application/json',
        });
        expect(renderMs).toBeLessThan(RENDER_BUDGET_MS);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
