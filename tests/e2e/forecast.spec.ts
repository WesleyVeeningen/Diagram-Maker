// Forecast and Cluster from the Analytics pane end to end (#34): drag them onto a view,
// then read what the pipeline computed and the renderer drew (window.__dmView). Expected
// numbers come from statsmodels and scikit-learn, written down once in
// src/render/analytics/forecast/reference/expected.ts, and from SQL on DuckDB in Node.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openOrders as openOrdersTable } from '../../src/compiler/duckdbTesting.ts';
import type { ModelsResult } from '../../src/render/analytics/forecast/index.ts';
import { reference } from '../../src/render/analytics/forecast/reference/expected.ts';
import { ordersDataSource } from '../../src/spec/index.ts';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

let db: Awaited<ReturnType<typeof openOrdersTable>>;

test.beforeAll(async () => {
    db = await openOrdersTable(ordersDataSource);
});
test.afterAll(() => db?.close());

const shelf = (page: Page, name: 'columns' | 'rows') => page.getByTestId(`shelf-${name}`);

async function dragField(page: Page, field: string, target: Locator) {
    await drag(page, page.getByTestId(`field-${field}`), await endOf(target));
}

// Press on a palette item, move past the slop so the drop zones open, then onto the target
async function dragAnalytics(page: Page, key: string, target: Locator) {
    const item = page.getByTestId(`analytics-${key}`);
    const box = (await item.boundingBox())!;
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 });
    await expect(page.getByTestId('analytics-drop-zones')).toBeVisible();
    const to = (await target.boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await expect(target).toHaveAttribute('data-over', 'true');
    await page.mouse.up();
    await expect(page.getByTestId('analytics-drop-zones')).toHaveCount(0);
}

// The forecasts and clusters of the view on screen, once it is ready
async function models(page: Page): Promise<ModelsResult | null> {
    return page.evaluate(() => {
        const state = window.__dmView?.state();
        if (state?.phase !== 'ready') return null;
        return (state.view?.analytics.models as ModelsResult | undefined) ?? null;
    });
}

// Marks the renderer drew: their row's values, colour and tooltip
async function drawnMarks(page: Page) {
    return page.evaluate(() => {
        const hook = window.__dmView!;
        const rows = hook.state().view!.input.rows;
        return (hook.scene()?.marks ?? []).map((mark) => ({
            row: rows[mark.row] as Record<string, unknown>,
            color: mark.color,
            tooltip: mark.tooltip.rows,
        }));
    });
}

// Screenshots wait for the dialog's fade and pop to finish
async function shoot(page: Page, name: string) {
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: test.info().outputPath(name) });
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await openOrders(page);
});

test('a forecast continues SUM(Sales) by month for a year, with its interval', async ({ page }) => {
    const columns = shelf(page, 'columns');
    await dragField(page, 'order_date', columns);
    await columns.getByTestId('pill').click();
    await page
        .getByRole('menu', { name: 'YEAR(Order Date) options' })
        .getByRole('group', { name: 'Date value' })
        .getByRole('menuitemradio', { name: 'Month' })
        .click();
    await expect(columns.getByTestId('pill')).toHaveText(['MONTH(Order Date)']);
    await dragField(page, 'sales', shelf(page, 'rows'));
    await expect(shelf(page, 'rows').getByTestId('pill')).toHaveText(['SUM(Sales)']);
    const months = db.run(
        "SELECT count(DISTINCT date_trunc('month', order_date)) AS n FROM ds_orders",
    )[0].n;
    await expect.poll(async () => (await drawnMarks(page)).length).toBe(Number(months));

    await page.getByTestId('pane-tab-analytics').click();
    await dragAnalytics(page, 'forecast', page.getByTestId('analytics-target-forecast'));

    await expect.poll(async () => (await models(page))?.forecasts.length ?? 0).toBe(1);
    const [forecast] = (await models(page))!.forecasts;
    // The model statsmodels ranks best on these 24 months, and its 12 months ahead
    expect(forecast.model.code).toBe('ANM');
    expect(forecast.level).toBe(0.95);
    expect(forecast.points).toHaveLength(12);
    forecast.points.forEach((point, i) => {
        expect(point.value).toBeCloseTo(reference.orders.ets.ANM.forecast[i], 0);
        expect(point.low!).toBeLessThan(point.value);
        expect(point.high!).toBeGreaterThan(point.value);
    });
    // Wider the further ahead, relative to the estimate (the season scales both)
    const widths = forecast.points.map((p) => (p.high! - p.low!) / p.value);
    expect(widths[11]).toBeGreaterThan(widths[0]);

    // Estimate marks after the actual ones, in their own colour, carrying their interval
    const marks = await drawnMarks(page);
    const estimates = marks.filter((m) => m.row.$forecast === 'Estimate');
    const actual = marks.filter((m) => m.row.$forecast === 'Actual');
    expect(estimates).toHaveLength(12);
    expect(actual).toHaveLength(Number(months));
    expect(new Set(estimates.map((m) => m.color)).size).toBe(1);
    expect(estimates[0].color).not.toBe(actual[0].color);
    for (const mark of estimates) {
        const interval = mark.tooltip.find((row) => row.label === '95% interval');
        expect(interval?.value).toMatch(/–/);
    }
    const legend = await page.evaluate(() =>
        window.__dmView!.scene()!.legends.map((l) => [l.title, l.entries.map((e) => e.label)]),
    );
    expect(legend).toEqual([['Forecast indicator', ['Actual', 'Estimate']]]);
    await shoot(page, 'forecast.png');

    // The dialog describes the model; one undo takes the forecast off again
    const listed = page.getByTestId(/^analytics-item-/);
    await expect(listed).toContainText('Forecast');
    await listed.getByRole('button', { name: 'Edit Forecast' }).click();
    const dialog = page.getByTestId('analytics-dialog');
    await expect(dialog.getByTestId('forecast-describe')).toContainText('ANM');
    await shoot(page, 'forecast-dialog.png');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.getByTestId('chart').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect.poll(async () => (await models(page))?.forecasts.length ?? 0).toBe(0);
    await expect.poll(async () => (await drawnMarks(page)).length).toBe(Number(months));
});

test('clusters split customers by sales and profit into coloured groups', async ({ page }) => {
    await dragField(page, 'sales', shelf(page, 'columns'));
    await dragField(page, 'profit', shelf(page, 'rows'));
    await dragField(page, 'customer_name', page.getByTestId('encoding-detail'));
    const customers = Number(
        db.run('SELECT count(DISTINCT customer_name) AS n FROM ds_orders')[0].n,
    );
    await expect.poll(async () => (await drawnMarks(page)).length).toBe(customers);

    await page.getByTestId('pane-tab-analytics').click();
    await dragAnalytics(page, 'cluster', page.getByTestId('analytics-target-cluster'));

    await expect.poll(async () => (await models(page))?.clusters?.k ?? 0).toBe(2);
    const summary = (await models(page))!.clusters!;
    expect(summary.auto).toBe(true);
    expect(summary.variables.map((v) => v.caption)).toEqual(['SUM(Sales)', 'SUM(Profit)']);

    // Each mark has its cluster's colour: two colours, five and seven customers
    const marks = await drawnMarks(page);
    const byCluster = new Map<string, { colors: Set<string>; names: string[] }>();
    for (const mark of marks) {
        const label = String(mark.row.$cluster);
        const entry = byCluster.get(label) ?? { colors: new Set(), names: [] };
        entry.colors.add(mark.color);
        const name = Object.values(mark.row).find(
            (v) => typeof v === 'string' && reference.customers.names.includes(v as never),
        );
        entry.names.push(String(name));
        byCluster.set(label, entry);
    }
    expect([...byCluster.keys()].sort()).toEqual(['Cluster 1', 'Cluster 2']);
    for (const { colors } of byCluster.values()) expect(colors.size).toBe(1);
    const [a, b] = [...byCluster.values()];
    expect([...a.colors][0]).not.toBe([...b.colors][0]);
    expect([a.names.length, b.names.length].sort()).toEqual([5, 7]);

    // The same partition scikit-learn finds for k = 2
    const sklearn = reference.customers.kmeans.labels['2'];
    for (const { names } of byCluster.values()) {
        const labels = new Set(
            names.map((n) => sklearn[reference.customers.names.indexOf(n as never)]),
        );
        expect(labels.size).toBe(1);
    }
    const legend = await page.evaluate(() =>
        window.__dmView!.scene()!.legends.map((l) => [l.title, l.entries.map((e) => e.label)]),
    );
    expect(legend).toEqual([['Clusters', ['Cluster 1', 'Cluster 2']]]);
    await shoot(page, 'clusters.png');

    // Describe clusters: sizes and centres
    await page.getByRole('button', { name: 'Edit Clusters' }).click();
    const table = page.getByTestId('analytics-dialog').getByTestId('cluster-describe');
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await expect(table).toContainText('SUM(Profit)');
    await shoot(page, 'clusters-dialog.png');
});
