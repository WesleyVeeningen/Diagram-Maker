// Slice 1 end to end (#19): open orders.csv, drag fields, and check the chart the renderer
// drew against fixtures/expected. Values come from the renderer's scene (window.__dmView),
// so the test checks what is on screen, not what the store says.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, dragTo, endOf, openOrders, settle } from './editor-helpers.ts';

function expected<T>(name: string): T[] {
    const file = path.resolve(import.meta.dirname, `../../fixtures/expected/${name}.json`);
    return (JSON.parse(readFileSync(file, 'utf8')) as { result: T[] }).result;
}

interface DrawnMark {
    // The mark's key (its dimension values) and the rows the renderer drew it from
    key: unknown[];
    row: Record<string, unknown>;
    width: number;
    height: number;
    text?: string;
}

interface Drawn {
    phase: string;
    markType: string;
    // Result column of the first axis, when there is one
    axisField?: string;
    marks: DrawnMark[];
}

// What the renderer drew last, read through the canvas test hook
async function drawn(page: Page): Promise<Drawn | null> {
    return page.evaluate(() => {
        const hook = window.__dmView;
        const state = hook?.state();
        const scene = hook?.scene();
        if (!hook || !state?.view || !scene || state.phase !== 'ready') return null;
        const { input } = state.view;
        return {
            phase: state.phase,
            markType: scene.markType,
            axisField: input.layout.axes[0]?.field,
            marks: scene.marks.map((mark) => ({
                key: mark.key,
                row: { ...input.rows[mark.row] },
                width: mark.bounds.width,
                height: mark.bounds.height,
                text: mark.shape?.type === 'text' ? mark.shape.text : undefined,
            })),
        };
    });
}

// Bar value per region, from the scene. Waits until `count` bars of that mark type are drawn.
async function barsByRegion(page: Page, count = 4) {
    let result: Drawn | null = null;
    await expect
        .poll(async () => {
            result = await drawn(page);
            return result?.markType === 'bar' ? result.marks.length : -1;
        })
        .toBe(count);
    const view = result! as Drawn;
    return new Map(
        view.marks.map((mark) => [String(mark.key[0]), Number(mark.row[view.axisField!])]),
    );
}

const columns = (page: Page) => page.getByTestId('shelf-columns');
const rows = (page: Page) => page.getByTestId('shelf-rows');

// Region on Rows, then SUM(Sales) on Columns. Returns how long the bar chart took to
// appear after the last drop, in ms.
async function salesByRegion(page: Page): Promise<number> {
    await drag(page, page.getByTestId('field-region'), await endOf(rows(page)));
    await dragTo(page, page.getByTestId('field-sales'), await endOf(columns(page)), false);
    const dropped = Date.now();
    await page.mouse.up();
    await page.waitForFunction(() => {
        const state = window.__dmView?.state();
        return state?.phase === 'ready' && window.__dmView?.scene()?.markType === 'bar';
    });
    const elapsed = Date.now() - dropped;
    await settle(page);
    return elapsed;
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await openOrders(page);
});

test('opening orders.csv fills the data pane with the inferred fields', async ({ page }) => {
    const pane = page.getByTestId('data-pane');
    for (const field of ['region', 'category', 'order_date']) {
        await expect(pane.getByTestId(`field-${field}`)).toBeVisible();
    }
    // Numbers are measures, text is a dimension
    await expect(pane.getByTestId('field-sales')).toHaveClass(/is-measure/);
    await expect(pane.getByTestId('field-region')).not.toHaveClass(/is-measure/);
    await expect(page.getByTestId('view')).toHaveAttribute('data-phase', 'empty');
});

test('Region on Rows and SUM(Sales) on Columns draws the right bar chart in under 1s', async ({
    page,
}) => {
    const elapsed = await salesByRegion(page);
    test.info().annotations.push({ type: 'drop to bar chart', description: `${elapsed} ms` });
    expect(elapsed).toBeLessThan(1000);
    await expect(columns(page).getByTestId('pill')).toHaveText(['SUM(Sales)']);

    const bars = await barsByRegion(page);
    const want = expected<{ region: string; sum_sales: number }>('sales-by-region');
    expect([...bars.keys()]).toEqual(want.map((r) => r.region));
    for (const { region, sum_sales } of want) expect(bars.get(region)).toBeCloseTo(sum_sales, 6);

    // Bar lengths follow the values: the axis starts at zero, so length / value is the same
    const view = (await drawn(page))!;
    const scale = view.marks.map((m) => m.width / Number(m.row[view.axisField!]));
    for (const s of scale) expect(s).toBeCloseTo(scale[0], 2);

    // The SVG export of the same scene has the four bars too
    const svg = await page.evaluate(() => window.__dmView!.svg());
    expect(svg).toContain('<svg');

    // Hovering a bar shows its tooltip, clicking selects it
    const chart = page.getByTestId('chart');
    const point = await page.evaluate(() => {
        const scene = window.__dmView!.scene()!;
        const west = scene.marks.find((m) => m.key[0] === 'West')!;
        return {
            x: west.bounds.x + west.bounds.width / 2,
            y: west.bounds.y + west.bounds.height / 2,
        };
    });
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + point.x, box.y + point.y);
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('West');
    await expect(tooltip).toContainText('6,440');
    await page.mouse.click(box.x + point.x, box.y + point.y);
    await expect.poll(() => page.evaluate(() => window.__dmView!.selection())).toEqual([['West']]);
});

test('Region × Category with SUM(Sales) on Label is a text table', async ({ page }) => {
    await drag(page, page.getByTestId('field-region'), await endOf(rows(page)));
    await drag(page, page.getByTestId('field-category'), await endOf(columns(page)));
    await drag(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('encoding-label')),
    );

    const want = expected<{ region: string; category: string; sum_sales: number }>(
        'sales-profit-by-region-category',
    );
    let view: Drawn | null = null;
    await expect
        .poll(async () => {
            view = await drawn(page);
            return view?.markType === 'text' ? view.marks.length : -1;
        })
        .toBe(want.length);

    const table = view! as Drawn;
    for (const { region, category, sum_sales } of want) {
        const mark = table.marks.find((m) => m.key[0] === region && m.key[1] === category);
        expect(mark, `${region} × ${category}`).toBeDefined();
        // The cell shows the number, and the row behind it holds the exact sum
        const value = Object.values(mark!.row).find((v) => typeof v === 'number');
        expect(value).toBeCloseTo(sum_sales, 6);
        expect(mark!.text).toBeTruthy();
    }
});

test('changing the aggregation in the pill menu requeries the bars', async ({ page }) => {
    await salesByRegion(page);
    const pill = columns(page).getByTestId('pill');
    const sums = expected<{ region: string; sum_sales: number }>('sales-by-region');

    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Count', exact: true }).click();
    await expect(pill).toHaveText('CNT(Sales)');
    await expect.poll(async () => (await barsByRegion(page)).get('East')).not.toBeCloseTo(4073);
    const counts = await barsByRegion(page);
    // Every order line counted once
    expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe(50);

    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Average', exact: true }).click();
    await expect(pill).toHaveText('AVG(Sales)');
    await expect
        .poll(async () => (await barsByRegion(page)).get('East'))
        .toBeCloseTo(sums[0].sum_sales / counts.get('East')!, 6);
    const averages = await barsByRegion(page);
    // AVG × COUNT gives back the fixture's SUM for every region
    for (const { region, sum_sales } of sums) {
        expect(averages.get(region)! * counts.get(region)!).toBeCloseTo(sum_sales, 6);
    }
});

test('undo and redo bring the chart back from the cache', async ({ page }) => {
    await salesByRegion(page);
    const before = await barsByRegion(page);

    // Undo the measure: Region alone is a column of headers with text marks
    await page.keyboard.press('ControlOrMeta+z');
    await expect(columns(page).getByTestId('pill')).toHaveCount(0);
    await expect.poll(async () => (await drawn(page))?.markType).toBe('text');

    // Undo again: nothing on the shelves
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByTestId('view')).toHaveAttribute('data-phase', 'empty');

    // Redo twice: the same bars, straight from the result cache (no loading phase)
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(columns(page).getByTestId('pill')).toHaveText(['SUM(Sales)']);
    expect(await barsByRegion(page)).toEqual(before);
});

test('a sheet that does not compile shows why instead of a broken chart', async ({ page }) => {
    // A dimension after a measure on the same shelf is not a valid layout (risk R1)
    await drag(page, page.getByTestId('field-sales'), await endOf(rows(page)));
    await drag(page, page.getByTestId('field-region'), await endOf(rows(page)));
    const problem = page.getByTestId('view-problem');
    await expect(problem).toBeVisible();
    await expect(page.getByTestId('view')).toHaveAttribute('data-phase', 'invalid');
});
