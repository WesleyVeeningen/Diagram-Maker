// Dashboards end to end (#27): two sheets on one dashboard, one tiled and one floating,
// saved as .dmw, reopened, and checked to have the same layout and the same values.
// Values come from each zone's scene (window.__dmDashboard), so the test checks what the
// renderer drew, not what the store says.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../../src/ui/dashboard/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

function expected<T>(name: string): T[] {
    const file = path.resolve(import.meta.dirname, `../../fixtures/expected/${name}.json`);
    return (JSON.parse(readFileSync(file, 'utf8')) as { result: T[] }).result;
}

interface ZoneValues {
    sheetId: string;
    markType: string;
    // First dimension value of each mark and its SUM(Sales)
    values: [string, number][];
}

// What every zone on the dashboard drew, by zone id. Null until every zone is ready.
async function zoneValues(page: Page): Promise<Record<string, ZoneValues> | null> {
    return page.evaluate(() => {
        const hook = window.__dmDashboard;
        if (!hook || hook.zones.size === 0) return null;
        const out: Record<string, ZoneValues> = {};
        for (const [id, zone] of hook.zones) {
            const state = zone.state();
            const scene = zone.scene();
            if (state.phase !== 'ready' || !state.view || !scene) return null;
            const { input } = state.view;
            // The measure axis: numbers, where a date axis holds ISO strings
            const axis = input.layout.axes.find(
                (a) => typeof input.rows[0]?.[a.field] === 'number',
            )?.field;
            if (!axis) return null;
            out[id] = {
                sheetId: zone.sheetId,
                markType: scene.markType,
                values: scene.marks.map((mark) => [
                    String(mark.key[0]),
                    Number(input.rows[mark.row][axis]),
                ]),
            };
        }
        return out;
    });
}

async function waitForZones(page: Page, count: number) {
    let result: Record<string, ZoneValues> | null = null;
    await expect
        .poll(async () => {
            result = await zoneValues(page);
            return result ? Object.keys(result).length : -1;
        })
        .toBe(count);
    return result! as Record<string, ZoneValues>;
}

// The tiles where the layout engine put them, plus the spec they came from
async function layoutOf(page: Page) {
    return page.evaluate(() => {
        const layout = window.__dmDashboard?.layout();
        const workbook = window.__dmEditor?.getState().workbook;
        return {
            canvas: layout?.canvas,
            zones: layout?.zones.map((z) => ({
                id: z.nodeId,
                kind: z.item.kind,
                floating: z.floating,
                rect: z.rect,
            })),
            spec: workbook?.dashboards[0],
        };
    });
}

async function renameTab(page: Page, id: string, name: string) {
    await page.locator(`#tab-${id}`).dblclick();
    const input = page.getByTestId('tab-rename');
    await input.fill(name);
    await input.press('Enter');
    await expect(page.locator(`#tab-${id}`)).toHaveText(name);
}

// Press on a pane entry, then move onto the canvas in steps, like a person
async function dragOnto(page: Page, from: Locator, to: { x: number; y: number }, shift = false) {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + 16, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 3 });
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await expect(page.getByTestId('drop-indicator')).toBeVisible();
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
    await expect(page.getByTestId('drop-indicator')).toHaveCount(0);
}

const columns = (page: Page) => page.getByTestId('shelf-columns');
const rows = (page: Page) => page.getByTestId('shelf-rows');

test('two sheets on a dashboard, one tiled and one floating, survive save and reopen', async ({
    page,
}) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await openOrders(page);

    // Sheet 1: SUM(Sales) by Region
    await drag(page, page.getByTestId('field-region'), await endOf(rows(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns(page)));
    await expect(columns(page).getByTestId('pill')).toHaveText(['SUM(Sales)']);
    await renameTab(page, 'sheet1', 'Sales by region');

    // Sheet 2: SUM(Sales) by month of Order Date
    await page.getByRole('button', { name: 'Add sheet' }).click();
    await expect(page.locator('#tab-sheet2')).toHaveAttribute('aria-selected', 'true');
    await drag(page, page.getByTestId('field-order_date'), await endOf(columns(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(rows(page)));
    // The pill menu can't pick Month yet (#21), so set the date level through the store
    await page.evaluate(() => {
        const store = window.__dmEditor!;
        store.getState().dispatch({
            label: 'Change Order Date to Month',
            apply: (wb) => ({
                ...wb,
                sheets: wb.sheets.map((sheet) =>
                    sheet.id !== 'sheet2'
                        ? sheet
                        : {
                              ...sheet,
                              columns: sheet.columns.map((pill) =>
                                  pill.field === 'order_date'
                                      ? { ...pill, date: { mode: 'trunc', level: 'month' } }
                                      : pill,
                              ),
                          },
                ),
            }),
        });
    });
    await renameTab(page, 'sheet2', 'Sales by month');

    // A dashboard: Sales by region tiled, Sales by month floating (Shift flips the mode)
    await page.getByTestId('new-dashboard').click();
    const canvas = page.getByTestId('dashboard-canvas');
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;
    await dragOnto(page, page.getByTestId('dash-sheet-sheet1'), {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    });
    await dragOnto(
        page,
        page.getByTestId('dash-sheet-sheet2'),
        { x: box.x + box.width * 0.7, y: box.y + box.height * 0.65 },
        true,
    );
    await expect(page.locator('[data-floating="true"]')).toHaveCount(1);
    await expect(page.locator('[data-floating="false"]')).toHaveCount(1);

    // Both zones drew the right numbers
    const before = await waitForZones(page, 2);
    const regions = expected<{ region: string; sum_sales: number }>('sales-by-region');
    const months = expected<{ month: string; sum_sales: number }>('sales-by-month');
    const bySheet = (values: Record<string, ZoneValues>, sheetId: string) =>
        Object.values(values).find((zone) => zone.sheetId === sheetId)!;
    const regionZone = bySheet(before, 'sheet1');
    expect(regionZone.markType).toBe('bar');
    expect(regionZone.values.map(([region]) => region).sort()).toEqual(
        regions.map((r) => r.region).sort(),
    );
    for (const { region, sum_sales } of regions) {
        expect(regionZone.values.find(([r]) => r === region)![1]).toBeCloseTo(sum_sales, 6);
    }
    const monthZone = bySheet(before, 'sheet2');
    expect(monthZone.values).toHaveLength(months.length);
    const total = (values: [string, number][]) => values.reduce((sum, [, v]) => sum + v, 0);
    expect(total(monthZone.values)).toBeCloseTo(
        months.reduce((sum, m) => sum + m.sum_sales, 0),
        6,
    );

    const layoutBefore = await layoutOf(page);
    expect(layoutBefore.zones?.map((z) => [z.kind, z.floating])).toEqual([
        ['sheet', false],
        ['sheet', true],
    ]);

    // Save as .dmw
    const downloading = page.waitForEvent('download');
    await page.getByTestId('save-workbook').click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('Dashboard 1.dmw');
    const saved = readFileSync((await download.path())!, 'utf8');
    expect(JSON.parse(saved).dashboards).toHaveLength(1);

    // Reopen in a fresh page: the data first, then the workbook
    await page.reload();
    await openOrders(page);
    await page.getByTestId('open-workbook-input').setInputFiles({
        name: 'Dashboard 1.dmw',
        mimeType: 'application/json',
        buffer: Buffer.from(saved),
    });
    await expect(page.locator('#tab-sheet1')).toHaveText('Sales by region');
    await page.locator('#tab-dashboard1').click();

    const after = await waitForZones(page, 2);
    expect(after).toEqual(before);
    expect(await layoutOf(page)).toEqual(layoutBefore);
});

test('dashboard edits are undoable: resize a split, move and remove tiles', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await openOrders(page);
    await drag(page, page.getByTestId('field-region'), await endOf(rows(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns(page)));

    await page.getByTestId('new-dashboard').click();
    const canvas = page.getByTestId('dashboard-canvas');
    const box = (await canvas.boundingBox())!;
    await dragOnto(page, page.getByTestId('dash-sheet-sheet1'), {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    });
    // A text tile on the left side of the sheet
    await dragOnto(page, page.getByTestId('dash-object-text'), {
        x: box.x + 60,
        y: box.y + box.height / 2,
    });
    const zones = async () => (await layoutOf(page)).zones!;
    const [text, sheet] = (await zones()).sort((a, b) => a.rect.x - b.rect.x);
    expect(text.kind).toBe('text');
    expect(text.rect.width).toBe(sheet.rect.width);

    // Drag the seam between them 100 px to the left
    const seam = page.locator('.dm-split').first();
    const seamBox = (await seam.boundingBox())!;
    await page.mouse.move(seamBox.x + seamBox.width / 2, seamBox.y + seamBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(seamBox.x + seamBox.width / 2 - 100, seamBox.y + seamBox.height / 2, {
        steps: 8,
    });
    await page.mouse.up();
    const resized = (await zones()).find((z) => z.kind === 'text')!;
    expect(resized.rect.width).toBe(text.rect.width - 100);

    // Undo puts the seam back; redo moves it again
    await page.keyboard.press('ControlOrMeta+z');
    await expect
        .poll(async () => (await zones()).find((z) => z.kind === 'text')!.rect.width)
        .toBe(text.rect.width);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect
        .poll(async () => (await zones()).find((z) => z.kind === 'text')!.rect.width)
        .toBe(text.rect.width - 100);

    // Delete removes the selected tile; undo brings it back
    await page.getByTestId(`zone-${text.id}`).click();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId(`zone-${text.id}`)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByTestId(`zone-${text.id}`)).toHaveCount(1);
});
