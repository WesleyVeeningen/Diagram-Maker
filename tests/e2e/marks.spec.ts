// The Marks card end to end (#20): encodings change what the renderer draws, Show Me
// rebuilds the view, and every change is one undo step. Values come from the renderer's
// scene (window.__dmView) and are checked against DuckDB in Node.
import { expect, test, type Page } from '@playwright/test';
import { openOrders as openOrdersTable } from '../../src/compiler/duckdbTesting.ts';
import { ordersDataSource } from '../../src/spec/index.ts';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

interface DrawnMark {
    key: unknown[];
    row: Record<string, unknown>;
    // Labels of the tooltip rows
    tooltip: string[];
    shape?: {
        type: string;
        symbol?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        r?: number;
    };
}

interface Drawn {
    markType: string;
    stacked: boolean;
    // Result column of the first y axis, and the column on each encoding
    yField?: string;
    color?: string;
    size?: string;
    marks: DrawnMark[];
    // Text drawn over the marks (labels, ticks, headers)
    texts: string[];
    legends: { title: string; kind: string; labels: string[] }[];
}

// What the renderer drew last, once the view is ready
async function drawn(page: Page): Promise<Drawn | null> {
    return page.evaluate(() => {
        const hook = window.__dmView;
        const state = hook?.state();
        const scene = hook?.scene();
        if (!hook || !state?.view || !scene || state.phase !== 'ready') return null;
        const { input } = state.view;
        return {
            markType: scene.markType,
            stacked: input.encoding.stack ?? false,
            yField: input.layout.axes.find((a) => a.orientation === 'y')?.field,
            color: input.encoding.color?.field,
            size: input.encoding.size?.field,
            marks: scene.marks.map((mark) => ({
                key: mark.key,
                row: { ...input.rows[mark.row] },
                tooltip: mark.tooltip.rows.map((r) => r.label),
                shape: mark.shape as DrawnMark['shape'],
            })),
            texts: scene.over.flatMap((n) => (n.type === 'text' ? [n.text] : [])),
            legends: scene.legends.map((l) => ({
                title: l.title,
                kind: l.kind,
                labels: l.entries.map((e) => e.label),
            })),
        };
    });
}

// Waits until the drawn view passes `ready`, then returns it
async function drawnWhen(page: Page, ready: (view: Drawn) => boolean): Promise<Drawn> {
    let view: Drawn | null = null;
    await expect
        .poll(async () => {
            view = await drawn(page);
            return view !== null && ready(view);
        })
        .toBe(true);
    return view!;
}

const shelf = (page: Page, name: 'columns' | 'rows') => page.getByTestId(`shelf-${name}`);
const encoding = (page: Page, name: string) => page.getByTestId(`encoding-${name}`);
const markType = (page: Page) => page.getByTestId('mark-type');

async function dragField(page: Page, field: string, target: ReturnType<typeof shelf>) {
    await drag(page, page.getByTestId(`field-${field}`), await endOf(target));
}

// Region on Columns, SUM(Sales) on Rows: vertical bars
async function salesByRegion(page: Page) {
    await dragField(page, 'region', shelf(page, 'columns'));
    await dragField(page, 'sales', shelf(page, 'rows'));
    await drawnWhen(page, (v) => v.markType === 'bar' && v.marks.length === 4);
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openOrders(page);
});

test('Segment on Color stacks the bars, and each segment matches DuckDB', async ({ page }) => {
    await salesByRegion(page);
    await dragField(page, 'segment', encoding(page, 'color'));

    // DuckDB in Node, on the same CSV: SUM(Sales) per Region × Segment
    const duck = await openOrdersTable(ordersDataSource);
    const want = duck.run(
        'SELECT region, segment, SUM(sales) AS sales FROM dsv_orders GROUP BY ALL ORDER BY ALL',
    );
    duck.close();

    const view = await drawnWhen(
        page,
        (v) => v.color !== undefined && v.marks.length === want.length,
    );
    expect(view.markType).toBe('bar');
    expect(view.stacked).toBe(true);
    for (const { region, segment, sales } of want) {
        const mark = view.marks.find((m) => m.key.includes(region) && m.key.includes(segment));
        expect(mark, `${region} × ${segment}`).toBeDefined();
        expect(Number(mark!.row[view.yField!])).toBeCloseTo(Number(sales), 6);
    }

    // Stacked: in each bar the segments sit on top of each other, and their heights add up
    // to the bar for the region total (one px scale for every bar)
    const totals = new Map<string, number>();
    for (const { region, sales } of want) {
        totals.set(String(region), (totals.get(String(region)) ?? 0) + Number(sales));
    }
    const scales: number[] = [];
    for (const [region, total] of totals) {
        const rects = view.marks
            .filter((m) => m.key.includes(region))
            .map((m) => m.shape!)
            .sort((a, b) => a.y! - b.y!);
        expect(new Set(rects.map((r) => Math.round(r.x!))).size).toBe(1);
        const top = rects[0].y!;
        const bottom = rects[rects.length - 1].y! + rects[rects.length - 1].height!;
        scales.push((bottom - top) / total);
    }
    for (const scale of scales) expect(scale).toBeCloseTo(scales[0], 1);

    // The colour legend lists the segments, sorted, with the one order without a segment
    // as Null at the end
    const segments = [...new Set(want.map((r) => r.segment))].map((s) => (s === null ? 'Null' : s));
    const legend = page.getByTestId('legend');
    await expect(legend.getByRole('region', { name: 'Segment legend' })).toBeVisible();
    await expect(legend.locator('li')).toHaveText(segments.map(String));
    expect(segments.slice(0, 3)).toEqual(['Consumer', 'Corporate', 'Home Office']);
});

test('Size scales circles by their value and gets a size legend', async ({ page }) => {
    await dragField(page, 'sales', shelf(page, 'columns'));
    await dragField(page, 'profit', shelf(page, 'rows'));
    await dragField(page, 'region', encoding(page, 'detail'));
    // Measure × measure is a circle view under Automatic
    await drawnWhen(page, (v) => v.markType === 'circle' && v.marks.length === 4);
    await expect(markType(page)).toHaveValue('auto');
    await expect(page.getByTestId('mark-resolved')).toHaveText('Circle');

    await dragField(page, 'quantity', encoding(page, 'size'));
    const view = await drawnWhen(page, (v) => v.size !== undefined && v.marks.length === 4);
    // Bigger quantity, bigger circle
    const byQuantity = [...view.marks].sort(
        (a, b) => Number(a.row[view.size!]) - Number(b.row[view.size!]),
    );
    const radii = byQuantity.map((m) => m.shape!.r!);
    expect(radii).toEqual([...radii].sort((a, b) => a - b));
    expect(radii[0]).toBeLessThan(radii[3]);
    expect(view.legends.map((l) => l.kind)).toContain('size');
    await expect(
        page.getByTestId('legend').getByRole('region', { name: /Quantity/ }),
    ).toBeVisible();
});

test('Label writes each bar value next to it', async ({ page }) => {
    await salesByRegion(page);
    await dragField(page, 'sales', encoding(page, 'label'));
    const view = await drawnWhen(page, (v) => v.texts.includes('6,440.35'));
    // One label per bar, with the bar's own value (up to two decimals)
    for (const mark of view.marks) {
        const value = Number(mark.row[view.yField!]);
        const text = value.toLocaleString('en-US', { maximumFractionDigits: 2 });
        expect(view.texts).toContain(text);
    }
});

test('Tooltip adds a field to the tooltip without splitting the marks', async ({ page }) => {
    await salesByRegion(page);
    await dragField(page, 'profit', encoding(page, 'tooltip'));
    await dragField(page, 'category', encoding(page, 'tooltip'));
    const view = await drawnWhen(page, (v) => v.marks[0]?.tooltip.includes('SUM(Profit)'));
    // A dimension on Tooltip is ATTR(): still one bar per region
    expect(view.marks).toHaveLength(4);
    expect(view.marks[0].tooltip).toContain('Category');
});

test('Shape gives each member its own glyph and a legend', async ({ page }) => {
    await dragField(page, 'sales', shelf(page, 'columns'));
    await dragField(page, 'profit', shelf(page, 'rows'));
    await dragField(page, 'region', encoding(page, 'detail'));
    await markType(page).selectOption('shape');
    await dragField(page, 'category', encoding(page, 'shape'));
    const view = await drawnWhen(
        page,
        (v) => v.markType === 'shape' && v.legends.some((l) => l.title.includes('Category')),
    );
    // Category adds to the level of detail: Region × Category
    const symbols = new Set(view.marks.map((m) => m.shape?.symbol));
    expect(symbols.size).toBe(3);
    await expect(page.getByTestId('legend').locator('.dm-legend-swatch')).toHaveCount(3);
});

test('Discrete and continuous on Color switch between a ramp and colour slots', async ({
    page,
}) => {
    await salesByRegion(page);
    await dragField(page, 'profit', encoding(page, 'color'));
    let view = await drawnWhen(page, (v) => v.legends.length > 0);
    expect(['sequential', 'diverging']).toContain(view.legends[0].kind);
    await expect(page.getByTestId('legend').locator('.dm-legend-bar')).toBeVisible();

    // The pill menu on the card makes it discrete: one slot per value
    await page.getByTestId('marks-pills').getByTestId('pill').click();
    await page.getByRole('menuitemradio', { name: 'Discrete' }).click();
    view = await drawnWhen(page, (v) => v.legends[0]?.kind === 'categorical');
    expect(view.legends[0].labels.length).toBeGreaterThan(1);
    await expect(page.getByTestId('legend').locator('li').first()).toBeVisible();

    // Undo brings the ramp back
    await page.keyboard.press('ControlOrMeta+z');
    await drawnWhen(page, (v) => v.legends[0]?.kind !== 'categorical');
});

test('Show Me lists every chart and applies one as an undo step', async ({ page }) => {
    await salesByRegion(page);
    await page.getByTestId('showme-button').click();
    const panel = page.getByTestId('showme-panel');
    await expect(panel.getByRole('button')).toHaveCount(24);

    // A chart these fields can't make says what it needs
    const scatter = panel.getByRole('button', { name: /Scatter plot/ });
    await expect(scatter).toHaveAttribute('aria-disabled', 'true');
    await scatter.hover();
    await expect(panel.locator('.dm-showme-foot')).toContainText('Scatter plot: needs');

    await panel.getByRole('button', { name: /Text table/ }).click();
    await expect(panel).toBeHidden();
    await drawnWhen(page, (v) => v.markType === 'text');

    await page.keyboard.press('ControlOrMeta+z');
    await drawnWhen(page, (v) => v.markType === 'bar' && v.marks.length === 4);
});

test('the mark type picker changes the marks, Automatic shows its pick, undo goes back', async ({
    page,
}) => {
    await salesByRegion(page);
    await expect(markType(page)).toHaveValue('auto');
    await expect(page.getByTestId('mark-resolved')).toHaveText('Bar');

    await markType(page).selectOption('circle');
    await drawnWhen(page, (v) => v.markType === 'circle');
    await markType(page).selectOption('line');
    await drawnWhen(page, (v) => v.markType === 'line');
    // Path is only offered for lines
    await expect(encoding(page, 'path')).toBeVisible();

    await page.keyboard.press('ControlOrMeta+z');
    await drawnWhen(page, (v) => v.markType === 'circle');
    await expect(markType(page)).toHaveValue('circle');
    await page.keyboard.press('ControlOrMeta+z');
    await drawnWhen(page, (v) => v.markType === 'bar');
    await expect(markType(page)).toHaveValue('auto');
    await expect(encoding(page, 'path')).toHaveCount(0);
});

test('two measures get a tab each, and a measure can have its own card', async ({ page }) => {
    await salesByRegion(page);
    await dragField(page, 'profit', shelf(page, 'rows'));
    const tabs = page.getByRole('tablist', { name: 'Marks cards' });
    await expect(tabs.getByRole('tab')).toHaveText(['All', 'SUM(Sales)', 'SUM(Profit)']);

    await tabs.getByRole('tab', { name: 'SUM(Profit)' }).click();
    await page.getByRole('button', { name: 'Give it its own marks' }).click();
    await markType(page).selectOption('circle');
    await expect(markType(page)).toHaveValue('circle');

    // Color dropped on this card goes to this card, not All
    await dragField(page, 'segment', encoding(page, 'color'));
    await expect(page.getByTestId('marks-pills').getByTestId('pill')).toHaveText(['Segment']);
    await tabs.getByRole('tab', { name: 'All' }).click();
    await expect(page.getByTestId('marks-pills').getByTestId('pill')).toHaveCount(0);
    await expect(markType(page)).toHaveValue('auto');
});
