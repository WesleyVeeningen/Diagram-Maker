/// <reference lib="dom" />
// Stories (#33) through the real UI: build a story with three points (two sheets and a
// dashboard with a filter applied in the story), caption them, reorder them by drag, save
// and reopen the .dmw, and check each point brings back its marks and its filter. Then share
// it as a .dmwx and play it in the viewer with the arrow keys.
//
// What the charts drew comes from the renderer's scenes (window.__dmDashboard: every chart a
// story point shows registers there). The numbers they must show come from the CSV itself.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/dashboard/testHook.ts';
import { drag, endOf, openOrders, ordersCsv } from './editor-helpers.ts';

// ---- The right answers, straight from the CSV ----

interface Order {
    region: string;
    category: string;
    segment: string;
    sales: number;
}

// The fixture has no quoted commas in these columns, but quotes elsewhere: split carefully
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

function readOrders(): Order[] {
    const [header, ...lines] = readFileSync(ordersCsv, 'utf8').split('\n');
    const at = Object.fromEntries(splitCsvLine(header).map((name, i) => [name, i]));
    return lines
        .filter((line) => line !== '')
        .map((line) => {
            const fields = splitCsvLine(line);
            return {
                region: fields[at.region],
                category: fields[at.category],
                segment: fields[at.segment],
                sales: Number(fields[at.sales]),
            };
        });
}

// SUM(Sales) by one column, rounded to cents
function salesBy(orders: Order[], key: 'region' | 'segment'): Record<string, number> {
    const out: Record<string, number> = {};
    for (const order of orders) {
        // An empty cell reads as null, and a null mark's key prints as "null"
        const value = order[key] === '' ? 'null' : order[key];
        out[value] = (out[value] ?? 0) + order.sales;
    }
    return Object.fromEntries(
        Object.entries(out)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, Math.round(v * 100) / 100]),
    );
}

// ---- What the point on screen drew ----

// Every chart on screen, by sheet id: mark key -> its measure, rounded. Null until each is
// drawn and ready.
async function drawn(page: Page): Promise<Record<string, Record<string, number>> | null> {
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
                scene.marks
                    .map((mark) => [
                        mark.key.map(String).join(' | '),
                        Math.round(Number(input.rows[mark.row][axis.field]) * 100) / 100,
                    ])
                    .sort(([a], [b]) => String(a).localeCompare(String(b))),
            );
        }
        return out;
    });
}

async function expectDrawn(page: Page, wanted: Record<string, Record<string, number>>) {
    await expect.poll(() => drawn(page), { timeout: 20_000 }).toEqual(wanted);
}

// The captions in the navigator, in order
const captions = (page: Page) => page.getByTestId('story-entry').allTextContents();

// Drags a navigator entry by the pointer and drops it before another one
async function dragEntry(page: Page, from: number, before: number) {
    const entries = page.getByTestId('story-entry');
    const source = (await entries.nth(from).boundingBox())!;
    const target = (await entries.nth(before).boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2 - 10, source.y + source.height / 2, {
        steps: 3,
    });
    await page.mouse.move(target.x + 8, target.y + target.height / 2, { steps: 12 });
    await expect(page.locator('.dm-story-entry[data-drop]')).toHaveCount(1);
    await page.mouse.up();
}

test('stories: build, caption, reorder, update, save, reopen and play', async ({
    page,
    context,
}) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const orders = readOrders();
    const rows = page.getByTestId('shelf-rows');
    const columns = page.getByTestId('shelf-columns');

    const byRegion = salesBy(orders, 'region');
    const byRegionNoTech = salesBy(
        orders.filter((o) => o.category !== 'Technology'),
        'region',
    );
    const bySegment = salesBy(orders, 'segment');

    // 1. Sheet 1: Region × SUM(Sales) with a Category quick filter that keeps everything
    await page.goto('/');
    await openOrders(page);
    await drag(page, page.getByTestId('field-region'), await endOf(rows));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns));
    await drag(
        page,
        page.getByTestId('field-category'),
        await endOf(page.getByTestId('shelf-filters')),
    );
    await expect(page.getByTestId('quick-filter').filter({ hasText: 'Category' })).toBeVisible();

    // 2. Sheet 2: Segment × SUM(Sales)
    await page.getByRole('button', { name: 'Add sheet' }).click();
    await expect(page.locator('#tab-sheet2')).toHaveAttribute('aria-selected', 'true');
    await drag(page, page.getByTestId('field-segment'), await endOf(rows));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns));

    // 3. A dashboard with Sheet 1 and its Category filter card
    await page.getByTestId('new-dashboard').click();
    await page.getByTestId('dash-sheet-sheet1').dblclick();
    await page.getByTestId('dash-object-filter').dblclick();
    await expect(page.getByTestId('dashboard-canvas').locator('[data-kind]')).toHaveCount(2);

    // 4. A story with the three of them, each captioned
    await page.getByTestId('new-story').click();
    await expect(page.locator('#tab-story1')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('story-editor')).toBeVisible();
    await page.getByTestId('story-add-sheet1').click();
    await page.getByTestId('story-add-sheet2').click();
    await page.getByTestId('story-add-dashboard1').click();
    await expect(page.getByTestId('story-entry')).toHaveCount(3);
    // The point just added is on screen
    await expect(page.getByTestId('story-entry').nth(2)).toHaveAttribute('aria-selected', 'true');

    const entries = page.getByTestId('story-entry');
    const caption = page.getByTestId('story-caption');
    await entries.nth(0).click();
    await caption.fill('Sales by region');
    await entries.nth(1).click();
    await caption.fill('Consumers buy the most');
    await entries.nth(2).click();
    await caption.fill('Without Technology');
    expect(await captions(page)).toEqual([
        'Sales by region',
        'Consumers buy the most',
        'Without Technology',
    ]);

    // 5. On the dashboard point, leave Technology out with the filter card, then Update
    await expectDrawn(page, { sheet1: byRegion });
    const card = page.getByTestId('viewer-filter').filter({ hasText: 'Category' });
    await card.getByRole('checkbox', { name: 'Technology' }).uncheck();
    await expect(page.getByTestId('story-update')).toBeEnabled();
    await expect(page.getByRole('status').filter({ hasText: 'Changed' })).toBeVisible();
    await expectDrawn(page, { sheet1: byRegionNoTech });
    await page.screenshot({ path: test.info().outputPath('0-story-point-changed.png') });
    await page.getByTestId('story-update').click();
    await expect(page.getByTestId('story-update')).toBeDisabled();

    // The sheet itself still keeps Technology: only the point changed
    await entries.nth(0).click();
    await expectDrawn(page, { sheet1: byRegion });
    await expect(
        page
            .getByTestId('viewer-filter')
            .filter({ hasText: 'Category' })
            .getByRole('checkbox', { name: 'Technology' }),
    ).toBeChecked();

    // Revert throws away a change that wasn't kept
    await page
        .getByTestId('viewer-filter')
        .filter({ hasText: 'Category' })
        .getByRole('checkbox', { name: 'Furniture' })
        .uncheck();
    await expect(page.getByTestId('story-revert')).toBeEnabled();
    await page.getByTestId('story-revert').click();
    await expect(
        page
            .getByTestId('viewer-filter')
            .filter({ hasText: 'Category' })
            .getByRole('checkbox', { name: 'Furniture' }),
    ).toBeChecked();
    await expectDrawn(page, { sheet1: byRegion });

    // 6. Drag the dashboard point to the front
    await dragEntry(page, 2, 0);
    expect(await captions(page)).toEqual([
        'Without Technology',
        'Sales by region',
        'Consumers buy the most',
    ]);
    await page.screenshot({ path: test.info().outputPath('1-story-editor.png') });

    // Undo puts the order back, redo moves it again: each edit is one step
    await page.getByRole('button', { name: /^Undo Move story point/ }).click();
    expect(await captions(page)).toEqual([
        'Sales by region',
        'Consumers buy the most',
        'Without Technology',
    ]);
    await page.getByRole('button', { name: /^Redo Move story point/ }).click();
    expect(await captions(page)).toEqual([
        'Without Technology',
        'Sales by region',
        'Consumers buy the most',
    ]);

    // The points, in their new order, with what each must show
    const expected: {
        caption: string;
        marks: Record<string, Record<string, number>>;
        technology?: boolean;
    }[] = [
        { caption: 'Without Technology', marks: { sheet1: byRegionNoTech }, technology: false },
        { caption: 'Sales by region', marks: { sheet1: byRegion }, technology: true },
        { caption: 'Consumers buy the most', marks: { sheet2: bySegment } },
    ];

    async function checkPoints(target: Page, step: (index: number) => Promise<void>) {
        for (const [index, point] of expected.entries()) {
            await step(index);
            await expect(target.getByTestId('story-entry').nth(index)).toHaveAttribute(
                'aria-selected',
                'true',
            );
            await expectDrawn(target, point.marks);
            if (point.technology !== undefined) {
                const box = target
                    .getByTestId('viewer-filter')
                    .filter({ hasText: 'Category' })
                    .getByRole('checkbox', { name: 'Technology' });
                if (point.technology) await expect(box).toBeChecked();
                else await expect(box).not.toBeChecked();
            }
        }
    }

    // 7. Save the .dmw and reopen it in a fresh page
    const saving = page.waitForEvent('download');
    await page.getByTestId('save-workbook').click();
    const dmwText = readFileSync((await (await saving).path())!, 'utf8');
    const saved = JSON.parse(dmwText);
    expect(saved.order).toEqual(['sheet1', 'sheet2', 'dashboard1', 'story1']);
    expect(saved.stories[0].points.map((p: { caption: string }) => p.caption)).toEqual(
        expected.map((p) => p.caption),
    );

    const reopened = await context.newPage();
    await reopened.setViewportSize({ width: 1440, height: 900 });
    await reopened.goto('/');
    await openOrders(reopened);
    await reopened.getByTestId('open-workbook-input').setInputFiles({
        name: 'Dashboard 1.dmw',
        mimeType: 'application/json',
        buffer: Buffer.from(dmwText),
    });
    await reopened.locator('#tab-story1').click();
    await expect(reopened.getByTestId('story-editor')).toBeVisible();
    expect(await captions(reopened)).toEqual(expected.map((p) => p.caption));
    await checkPoints(reopened, (index) => reopened.getByTestId('story-entry').nth(index).click());
    await expect(reopened.getByTestId('story-update')).toBeDisabled();
    await expect(reopened.getByTestId('open-problems')).toHaveCount(0);

    // A file whose point shows a sheet that is gone still opens, and the editor says why
    const broken = JSON.parse(dmwText);
    broken.stories[0].points[0].target = 'sheet9';
    await reopened.getByTestId('open-workbook-input').setInputFiles({
        name: 'Broken.dmw',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(broken)),
    });
    await expect(reopened.getByTestId('open-problems')).toHaveText('1 problem');
    await reopened.getByTestId('open-problems').click();
    await expect(reopened.getByTestId('open-problems-list')).toHaveText(
        'Story point shows "sheet9", which is gone',
    );
    await reopened.keyboard.press('Escape');
    await expect(reopened.getByTestId('open-problems-list')).toHaveCount(0);
    // The list follows the workbook: undoing the open takes the problem away
    await reopened.keyboard.press('ControlOrMeta+z');
    await expect(reopened.getByTestId('open-problems')).toHaveCount(0);
    await reopened.close();

    // 8. Share as .dmwx and play it in the viewer, stepping with the arrow keys
    await page.getByTestId('share').click();
    const downloading = page.waitForEvent('download');
    await page.getByTestId('share-dialog').getByTestId('share-download').click();
    const dmwx = readFileSync((await (await downloading).path())!);

    const origin = new URL(page.url()).origin;
    await context.route(`${origin}/saved/Story.dmwx`, (route) =>
        route.fulfill({ body: dmwx, contentType: 'application/zip' }),
    );
    const viewer = await context.newPage();
    await viewer.setViewportSize({ width: 1440, height: 900 });
    await viewer.goto(`/?wb=${encodeURIComponent(`${origin}/saved/Story.dmwx`)}`);
    await expect(viewer.getByTestId('viewer')).toBeVisible({ timeout: 30_000 });
    await viewer.getByRole('tab', { name: 'Story 1' }).click();
    await expect(viewer.getByTestId('story-frame')).toBeVisible();
    // Read-only: no caption field, no Update
    await expect(viewer.getByTestId('story-caption')).toHaveCount(0);
    await expect(viewer.getByTestId('story-update')).toHaveCount(0);
    // Away from the tab bar, so the arrows step the story and not the tabs
    await viewer.getByTestId('story-title').click();
    await checkPoints(viewer, async (index) => {
        if (index > 0) await viewer.keyboard.press('ArrowRight');
    });
    await viewer.screenshot({ path: test.info().outputPath('2-story-viewer.png') });

    // Back with the arrow key: the first point shows its own filter again
    await viewer.keyboard.press('ArrowLeft');
    await viewer.keyboard.press('ArrowLeft');
    await expectDrawn(viewer, expected[0].marks);
    // And the navigator works too
    await viewer.getByTestId('story-next').click();
    await expectDrawn(viewer, expected[1].marks);
    await viewer.close();
});
