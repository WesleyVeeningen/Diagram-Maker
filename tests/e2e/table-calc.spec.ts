// Table calcs end to end (#23): put a running total on SUM(Sales) from the pill menu and
// check the bars the renderer drew. Values come from the renderer's scene (window.__dmView).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

const salesByRegion = (
    JSON.parse(
        readFileSync(
            path.resolve(import.meta.dirname, '../../fixtures/expected/sales-by-region.json'),
            'utf8',
        ),
    ) as { result: { region: string; sum_sales: number }[] }
).result;

// The bars as drawn: region, the axis column and the value on it
async function bars(page: Page) {
    return page.evaluate(() => {
        const hook = window.__dmView;
        const state = hook?.state();
        const scene = hook?.scene();
        if (!state?.view || !scene || state.phase !== 'ready' || scene.markType !== 'bar')
            return null;
        const { input } = state.view;
        const field = input.layout.axes[0]?.field;
        if (!field) return null;
        return {
            field,
            bars: scene.marks.map((mark) => ({
                region: String(mark.key[0]),
                value: Number(input.rows[mark.row][field]),
            })),
        };
    });
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await openOrders(page);
});

test('"Running total" from the pill menu runs down the regions', async ({ page }) => {
    await drag(page, page.getByTestId('field-region'), await endOf(page.getByTestId('shelf-rows')));
    await drag(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('shelf-columns')),
    );
    const pill = page.getByTestId('shelf-columns').getByTestId('pill');
    await expect(pill).toHaveText(['SUM(Sales)']);

    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Running total' }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    // The pill shows it runs a table calc
    await expect(pill.getByTitle('Table calculation')).toBeVisible();

    // The axis reads the table calc's column once the new view is drawn
    let drawn: Awaited<ReturnType<typeof bars>> = null;
    await expect
        .poll(async () => {
            drawn = await bars(page);
            return drawn?.field.startsWith('$tc_') ? drawn.bars.length : -1;
        })
        .toBe(salesByRegion.length);

    // Nothing is across and Region is down, so the default is Table (down): each bar adds
    // its region's sales to the ones above it
    const result = drawn!.bars;
    expect(result.map((bar) => bar.region)).toEqual(salesByRegion.map((row) => row.region));
    let running = 0;
    salesByRegion.forEach((row, index) => {
        running += row.sum_sales;
        expect(result[index].value).toBeCloseTo(running, 6);
    });

    // The menu shows the checked quick calc, and Clear goes back to plain SUM(Sales)
    await pill.click();
    await expect(page.getByRole('menuitemradio', { name: 'Running total' })).toHaveAttribute(
        'aria-checked',
        'true',
    );
    await page.getByRole('menuitem', { name: 'Clear table calculation' }).click();
    await expect.poll(async () => (await bars(page))?.field.startsWith('$tc_')).toBe(false);
});
