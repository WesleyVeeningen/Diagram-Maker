// Filters end to end (#21): drop a field on Filters, change it in the quick filter card or
// the filter dialog, and check the bars the renderer drew. Values come from the renderer's
// scene (window.__dmView), so the test checks what is on screen.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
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

// Bar value per region, read from the scene once it has `count` bars
async function bars(page: Page, count: number): Promise<Map<string, number>> {
    const read = () =>
        page.evaluate(() => {
            const hook = window.__dmView;
            const state = hook?.state();
            const scene = hook?.scene();
            if (!state?.view || !scene || state.phase !== 'ready' || scene.markType !== 'bar') {
                return null;
            }
            const { input } = state.view;
            const axis = input.layout.axes[0]?.field ?? '';
            return scene.marks.map(
                (mark) => [String(mark.key[0]), Number(input.rows[mark.row][axis])] as const,
            );
        });
    await expect.poll(async () => (await read())?.length ?? -1).toBe(count);
    return new Map((await read())!);
}

function expectBars(drawn: Map<string, number>, regions: string[]) {
    expect([...drawn.keys()]).toEqual(regions);
    for (const region of regions)
        expect(drawn.get(region)).toBeCloseTo(salesByRegion.get(region)!, 6);
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openOrders(page);
    // Region on Rows, SUM(Sales) on Columns, and Region on Filters
    await drag(page, page.getByTestId('field-region'), await endOf(page.getByTestId('shelf-rows')));
    await drag(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('shelf-columns')),
    );
    await bars(page, 4);
    await drag(
        page,
        page.getByTestId('field-region'),
        await endOf(page.getByTestId('shelf-filters')),
    );
    await expect(page.getByTestId('filter')).toHaveCount(1);
});

test('the quick filter: keep only East, and the bars follow', async ({ page }) => {
    const card = page.getByTestId('quick-filter');
    await expect(card).toContainText('Region');
    // A fresh filter keeps every region
    for (const region of ['East', 'North', 'South', 'West']) {
        await expect(card.getByRole('checkbox', { name: region })).toBeChecked();
    }

    await card.getByRole('button', { name: 'None' }).click();
    await card.getByRole('checkbox', { name: 'East' }).check();
    expectBars(await bars(page, 1), ['East']);
    await expect(page.getByTestId('filter')).toHaveAttribute('title', 'East');

    // Undo goes back one click at a time: None, then all four regions
    const undo = page.getByRole('button', { name: 'Undo Filter Region' });
    await undo.click();
    await expect(card.getByRole('checkbox', { name: 'East' })).not.toBeChecked();
    await undo.click();
    expectBars(await bars(page, 4), ['East', 'North', 'South', 'West']);
});

test('the filter dialog: a wildcard keeps East and West, Cancel changes nothing', async ({
    page,
}) => {
    await page.getByTestId('filter').click();
    const dialog = page.getByTestId('filter-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading')).toHaveText('Filter Region');

    // Cancel first: nothing changes
    await dialog.getByRole('tab', { name: 'Wildcard' }).click();
    await dialog.getByRole('textbox', { name: 'Match value' }).fill('st');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expectBars(await bars(page, 4), ['East', 'North', 'South', 'West']);

    // Then for real: "contains st" is East and West
    await page.getByTestId('filter').focus();
    await page.keyboard.press('Enter');
    await dialog.getByRole('tab', { name: 'Wildcard' }).click();
    await dialog.getByRole('textbox', { name: 'Match value' }).fill('st');
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect(dialog).toHaveCount(0);
    expectBars(await bars(page, 2), ['East', 'West']);
    await expect(
        page.getByTestId('quick-filter').getByRole('textbox', { name: 'Match value' }),
    ).toHaveValue('st');
});

test('a measure filter: SUM(Sales) at least 4,000', async ({ page }) => {
    await drag(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('shelf-filters')),
    );
    const card = page.getByTestId('quick-filter').filter({ hasText: 'SUM(Sales)' });
    await expect(card.getByRole('slider', { name: 'Minimum' })).toBeVisible();

    const min = card.getByRole('spinbutton', { name: 'Minimum' });
    await min.fill('4000');
    await min.press('Enter');
    expectBars(await bars(page, 2), ['East', 'West']);
    await expect(page.getByTestId('filter').nth(1)).toHaveAttribute('data-stage', 'measure');
});
