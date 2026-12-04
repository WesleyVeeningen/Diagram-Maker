// The Analytics pane end to end (#29): drag an average line and a linear trend line from
// the pane onto a chart, then read the values the renderer drew (window.__dmView). The
// expected numbers come from SQL run here on DuckDB in Node (avg, regr_slope,
// regr_intercept, regr_r2), never from the app's own code.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openOrders as openOrdersTable } from '../../src/compiler/duckdbTesting.ts';
import type { SceneAnnotation } from '../../src/render/index.ts';
import { ordersDataSource } from '../../src/spec/index.ts';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

let db: Awaited<ReturnType<typeof openOrdersTable>>;

test.beforeAll(async () => {
    db = await openOrdersTable(ordersDataSource);
});
test.afterAll(() => db?.close());

function scalar(sql: string): number {
    const [row] = db.run(sql);
    return Number(Object.values(row)[0]);
}

const shelf = (page: Page, name: 'columns' | 'rows') => page.getByTestId(`shelf-${name}`);

async function dragField(page: Page, field: string, target: Locator) {
    await drag(page, page.getByTestId(`field-${field}`), await endOf(target));
}

// Press on a palette item, move past the slop so the drop zones open, then move onto the
// target and let go
async function dragAnalytics(page: Page, key: string, target: Locator) {
    const item = page.getByTestId(`analytics-${key}`);
    const box = (await item.boundingBox())!;
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 });
    await expect(page.getByTestId('analytics-drop-zones')).toBeVisible();
    await expect(page.locator('[data-analytics-ghost]')).toBeVisible();
    const to = (await target.boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await expect(target).toHaveAttribute('data-over', 'true');
    await page.mouse.up();
    await expect(page.getByTestId('analytics-drop-zones')).toHaveCount(0);
    await expect(page.locator('[data-analytics-ghost]')).toHaveCount(0);
}

// The analytics the renderer drew last, once the view is ready
async function annotations(page: Page): Promise<SceneAnnotation[]> {
    return page.evaluate(() => {
        const hook = window.__dmView;
        if (hook?.state().phase !== 'ready') return [];
        return hook.scene()?.annotations ?? [];
    });
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await openOrders(page);
});

test('an average line across the region bars sits at the average of their sums', async ({
    page,
}) => {
    await dragField(page, 'region', shelf(page, 'columns'));
    await dragField(page, 'sales', shelf(page, 'rows'));
    await expect(shelf(page, 'rows').getByTestId('pill')).toHaveText(['SUM(Sales)']);

    await page.getByTestId('pane-tab-analytics').click();
    await expect(page.getByTestId('analytics-pane')).toBeVisible();
    await dragAnalytics(
        page,
        'average',
        page.locator('[data-testid^="analytics-target-axis:"][data-testid$=":table"]'),
    );

    const want = scalar(
        'SELECT avg(s) FROM (SELECT region, sum(sales) AS s FROM ds_orders GROUP BY region)',
    );
    // Region across makes a pane per region: Table scope draws the same line in each
    await expect.poll(async () => (await annotations(page)).length).toBe(4);
    const lines = await annotations(page);
    const [line] = lines;
    for (const each of lines) {
        expect(each).toMatchObject({ kind: 'referenceLine', item: line.item });
        expect(each.values).toHaveLength(1);
        expect(each.values[0]).toBeCloseTo(want, 6);
    }
    expect(line.tooltip.rows.map((row) => row.label)).toContain('Average');

    // Listed in the pane, and one undo takes it off again
    const listed = page.getByTestId(`analytics-item-${line.item}`);
    await expect(listed).toContainText('Average');
    await expect(listed).toContainText('SUM(Sales) · Table');
    await page.getByTestId('chart').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(listed).toHaveCount(0);
    await expect.poll(async () => (await annotations(page)).length).toBe(0);
});

test('a linear trend line through sales and profit per sub-category matches regr_*', async ({
    page,
}) => {
    await dragField(page, 'sales', shelf(page, 'columns'));
    await dragField(page, 'profit', shelf(page, 'rows'));
    await dragField(page, 'sub_category', page.getByTestId('encoding-detail'));
    const points = scalar("SELECT count(DISTINCT coalesce(sub_category, '')) FROM ds_orders");
    await expect
        .poll(() =>
            page.evaluate(() => {
                const scene = window.__dmView?.scene();
                return scene?.markType === 'circle' ? scene.marks.length : -1;
            }),
        )
        .toBe(points);

    await page.getByTestId('pane-tab-analytics').click();
    await dragAnalytics(page, 'trend', page.getByTestId('analytics-target-model:linear'));

    const per = `(SELECT sub_category, sum(sales) AS x, sum(profit) AS y
                  FROM ds_orders GROUP BY sub_category)`;
    const slope = scalar(`SELECT regr_slope(y, x) FROM ${per}`);
    const intercept = scalar(`SELECT regr_intercept(y, x) FROM ${per}`);
    const r2 = scalar(`SELECT regr_r2(y, x) FROM ${per}`);

    await expect
        .poll(async () => (await annotations(page)).map((a) => a.kind))
        .toEqual(['trendLine']);
    const [trend] = await annotations(page);
    expect(trend.stats!.n).toBe(points);
    expect(trend.stats!.coefficients[0]).toBeCloseTo(intercept, 6);
    expect(trend.stats!.coefficients[1]).toBeCloseTo(slope, 9);
    expect(trend.stats!.rSquared).toBeCloseTo(r2, 9);
    const rows = Object.fromEntries(trend.tooltip.rows.map((row) => [row.label, row.value]));
    expect(rows['R-squared']).toBe(r2.toFixed(4));
    expect(rows['p-value']).toBeDefined();

    // Right-click on the pane row: Remove takes it off the view
    await page.getByTestId(`analytics-item-${trend.item}`).click({ button: 'right' });
    await page.getByTestId('analytics-menu').getByText('Remove').click();
    await expect.poll(async () => (await annotations(page)).length).toBe(0);
});
