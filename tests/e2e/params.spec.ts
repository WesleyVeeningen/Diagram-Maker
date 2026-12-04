// Parameters, sets, bins and hierarchies end to end (#25): build them in the data pane like a
// person does, then check what the renderer drew (window.__dmView) against numbers worked
// out by hand on fixtures/orders.csv (see src/calc/params/duckdb.test.ts).
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

const columns = (page: Page) => page.getByTestId('shelf-columns');
const rows = (page: Page) => page.getByTestId('shelf-rows');

// The marks drawn once the view is ready: their key and first numeric value
async function marks(page: Page) {
    return page.evaluate(() => {
        const hook = window.__dmView;
        const state = hook?.state();
        const scene = hook?.scene();
        if (!state?.view || !scene || state.phase !== 'ready') return null;
        const { input } = state.view;
        // The scene can still be the previous view's for a frame: wait for it to match
        if (scene.marks.some((mark) => !input.rows[mark.row])) return null;
        const axis = input.layout.axes[0]?.field;
        return scene.marks.map((mark) => {
            const value = axis ? Number(input.rows[mark.row][axis]) : null;
            // Money to the cent, like the fixtures
            return {
                key: mark.key.map(String),
                value: value === null ? null : Math.round(value * 100) / 100,
            };
        });
    });
}

async function markCount(page: Page) {
    return (await marks(page))?.length ?? -1;
}

// key → value of every mark, once `count` marks are drawn
async function valuesByKey(page: Page, count: number) {
    await expect.poll(() => markCount(page)).toBe(count);
    const drawn = (await marks(page))!;
    return Object.fromEntries(drawn.map((m) => [m.key.join(' | '), m.value]));
}

async function fieldAction(page: Page, fieldId: string, item: string) {
    const row = page.getByTestId(`field-${fieldId}`);
    await row.hover();
    await page.getByTestId(`field-actions-${fieldId}`).click();
    await page.getByRole('menuitem', { name: item }).click();
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openOrders(page);
});

test('bins: create Sales (bin) in the data pane and draw a histogram (vizql.md Ex 12)', async ({
    page,
}) => {
    await fieldAction(page, 'sales', 'Bins…');
    const dialog = page.getByTestId('bin-dialog');
    await expect(dialog.getByLabel('Name')).toHaveValue('Sales (bin)');
    // The suggestion for 50 values from 1.8 to 1,799 is 100
    await expect(dialog.locator('#bin-size')).toHaveValue('100');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).toBeHidden();

    const bin = page.getByTestId('field-bin1');
    await expect(bin).toContainText('Sales (bin)');
    await drag(page, bin, await endOf(columns(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(rows(page)));
    const pill = rows(page).getByTestId('pill');
    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Count', exact: true }).click();
    await expect(pill).toHaveText('CNT(Sales)');

    // duckdb: select floor(sales/100)*100, count(sales) from 'orders.csv' group by 1
    expect(await valuesByKey(page, 11)).toEqual({
        '0': 23,
        '100': 8,
        '200': 4,
        '300': 3,
        '500': 2,
        '700': 1,
        '800': 4,
        '1000': 1,
        '1100': 1,
        '1200': 2,
        '1700': 1,
    });
});

test('date hierarchy: drill down YEAR → QUARTER → MONTH and back up', async ({ page }) => {
    await drag(page, page.getByTestId('field-order_date'), await endOf(columns(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(rows(page)));
    const pills = columns(page).getByTestId('pill');
    await expect(pills).toHaveText(['YEAR(Order Date)']);
    await expect.poll(() => markCount(page)).toBe(2);

    // + on the pill adds the quarter right after it
    await pills.first().getByTestId('drill').click();
    await expect(pills).toHaveText(['YEAR(Order Date)', 'QUARTER(Order Date)']);
    await expect(pills.first().getByTestId('drill')).toHaveAttribute('data-drill', 'up');
    await expect.poll(() => markCount(page)).toBe(8);

    // + on a column header of the quarter level adds the month
    const header = await page.evaluate(() => {
        const scene = window.__dmView!.scene()!;
        const h = scene.headers.find((x) => x.key.axis === 'col' && x.key.path.length === 2)!;
        return { x: h.rect.x + h.rect.width / 2, y: h.rect.y + h.rect.height / 2 };
    });
    const chart = (await page.getByTestId('chart').boundingBox())!;
    await page.mouse.move(chart.x + header.x, chart.y + header.y);
    const headerDrill = page.getByTestId('header-drill');
    await expect(headerDrill).toHaveAttribute('data-drill', 'down');
    await headerDrill.click();
    await expect(pills).toHaveText([
        'YEAR(Order Date)',
        'QUARTER(Order Date)',
        'MONTH(Order Date)',
    ]);
    // duckdb: select count(distinct strftime(order_date, '%Y-%m')) from 'orders.csv'
    await expect.poll(() => markCount(page)).toBe(24);

    // − on the year takes every deeper level away
    await pills.first().getByTestId('drill').click();
    await expect(pills).toHaveText(['YEAR(Order Date)']);
    await expect.poll(() => markCount(page)).toBe(2);

    // Undo brings the drilled view back
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect(pills).toHaveCount(3);
});

test('geo hierarchy: drop State on Region and City on State, then drill', async ({ page }) => {
    const pane = page.getByTestId('data-pane');
    await drag(
        page,
        pane.getByTestId('field-state'),
        await centerOf(pane.getByTestId('field-region')),
    );
    await expect(page.getByTestId('hierarchy-h1')).toContainText('Region, Hierarchy');
    await drag(
        page,
        pane.getByTestId('field-city'),
        await centerOf(pane.getByTestId('field-state')),
    );
    const levels = page.getByTestId('hierarchy-h1').locator('..').locator('.dm-field-name');
    await expect(levels).toHaveText(['Region, Hierarchy', 'Region', 'State', 'City']);

    await drag(page, pane.getByTestId('field-region'), await endOf(rows(page)));
    await drag(page, pane.getByTestId('field-sales'), await endOf(columns(page)));
    const pills = rows(page).getByTestId('pill');
    const regions = await valuesByKey(page, 4);
    expect(regions).toEqual({ East: 4073, North: 2832.8, South: 2651.6, West: 6440.35 });

    await pills.first().getByTestId('drill').click();
    await expect(pills).toHaveText(['Region', 'State']);
    // duckdb: select count(distinct (region, state)) from 'orders.csv' → 12
    await expect.poll(() => markCount(page)).toBe(12);
    const byState = (await marks(page))!;
    expect(new Set(byState.map((m) => m.key[0]))).toEqual(
        new Set(['East', 'North', 'South', 'West']),
    );

    await pills.nth(1).getByTestId('drill').click();
    await expect(pills).toHaveText(['Region', 'State', 'City']);
    // duckdb: select count(*) from (select distinct region, state, city ...) → 13
    await expect.poll(() => markCount(page)).toBe(13);
    // The last level has no + of its own
    await expect(pills.nth(2).getByTestId('drill')).toHaveCount(0);

    // Up from Region: back to the four region bars with the same totals
    await pills.first().getByTestId('drill').click();
    await expect(pills).toHaveText(['Region']);
    expect(await valuesByKey(page, 4)).toEqual(regions);
});

test('a parameter drives a Top N set, and its control on the canvas changes the view', async ({
    page,
}) => {
    // Parameter: Top N, whole number from 1 to 12, now 3
    await page.getByTestId('create-parameter').click();
    const paramDialog = page.getByTestId('parameter-dialog');
    await paramDialog.getByLabel('Name').fill('Top N');
    await paramDialog.getByLabel('Minimum').fill('1');
    await paramDialog.getByLabel('Maximum').fill('12');
    await paramDialog.getByLabel('Step').fill('1');
    await paramDialog.getByLabel('Current value').fill('3');
    await paramDialog.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('parameter-row-param1')).toContainText('3');

    // Set: top Customer Name by SUM(Sales), N from the parameter
    await fieldAction(page, 'customer_name', 'Set…');
    const setDialog = page.getByTestId('set-dialog');
    await setDialog.getByLabel('Name').fill('Top customers');
    await setDialog.getByRole('tab', { name: 'Top' }).click();
    await setDialog.getByLabel('N from').selectOption({ label: 'Top N' });
    await setDialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Sales' });
    await setDialog.getByRole('button', { name: 'Create' }).click();
    await expect(setDialog).toBeHidden();

    await drag(page, page.getByTestId('field-set1'), await endOf(rows(page)));
    await drag(page, page.getByTestId('field-sales'), await endOf(columns(page)));

    // Top 3: Jonas Müller 3145.7 + Mateo Alvarez 2245.9 + Hiro Tanaka 1880.3
    let bars = await valuesByKey(page, 2);
    expect(bars.In).toBeCloseTo(7271.9, 6);
    expect(bars.Out).toBeCloseTo(15997.75 - 7271.9, 6);

    // The slider beside the sheet: one step up adds Dmitri Volkov (1801.9)
    const slider = page.getByTestId('parameter-param1').getByRole('slider');
    await expect(slider).toHaveValue('3');
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await expect(slider).toHaveValue('4');
    await expect.poll(async () => (await valuesByKey(page, 2)).In).toBeCloseTo(9073.8, 6);
    bars = await valuesByKey(page, 2);
    expect(bars.Out).toBeCloseTo(15997.75 - 9073.8, 6);
});

async function centerOf(locator: import('@playwright/test').Locator) {
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
