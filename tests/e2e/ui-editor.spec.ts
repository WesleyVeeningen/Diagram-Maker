import { expect, test, type Locator, type Page } from '@playwright/test';

interface SheetSpec {
    columns: { id: string; field: string; aggregation?: string; kind?: string }[];
    rows: { id: string; field: string; aggregation?: string; kind?: string }[];
    filters: { id: string; field: string }[];
    layers: { encodings: Record<string, unknown> }[];
}

// The sheet as the debug panel shows it
async function sheetSpec(page: Page): Promise<SheetSpec> {
    return JSON.parse(await page.getByTestId('spec-json').innerText()) as SheetSpec;
}

async function fieldsOn(page: Page, shelf: 'rows' | 'columns'): Promise<string[]> {
    return (await sheetSpec(page))[shelf].map((pill) => pill.field);
}

// Drag with real pointer events, the way a person does: press, move in small steps, release
async function drag(page: Page, from: Locator, to: { x: number; y: number }) {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 24, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    // Wait for the ghost to settle, like a person would before the next action
    await expect(page.locator('[data-ghost]')).toHaveCount(0);
    // dnd-kit swallows clicks until a 50ms timer after the drop has run; a busy page can run
    // it late, so wait for a timer of our own that expires after it
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
}

// A point on the right end of a shelf, past its last pill
async function endOf(target: Locator) {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width - 24, y: box.y + box.height / 2 };
}

// A point just left of a pill, so the drop lands in front of it
async function before(pill: Locator) {
    const box = (await pill.boundingBox())!;
    return { x: box.x + 2, y: box.y + box.height / 2 };
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('toggle-spec').click();
});

test('dragging fields onto shelves updates the spec', async ({ page }) => {
    const columns = page.getByTestId('shelf-columns');
    const rows = page.getByTestId('shelf-rows');

    await drag(page, page.getByTestId('field-sales'), await endOf(columns));
    await drag(page, page.getByTestId('field-category'), await endOf(rows));
    await drag(
        page,
        page.getByTestId('field-segment'),
        await endOf(page.getByTestId('encoding-color')),
    );

    await expect(columns.getByTestId('pill')).toHaveText(['SUM(Sales)']);
    await expect(rows.getByTestId('pill')).toHaveText(['Category']);
    const spec = await sheetSpec(page);
    expect(spec.columns).toEqual([{ id: 'p1', field: 'sales', aggregation: 'sum' }]);
    expect(spec.rows).toEqual([{ id: 'p2', field: 'category' }]);
    expect(spec.layers[0].encodings.color).toEqual({ id: 'p3', field: 'segment' });
});

test('reorders pills on a shelf and moves them between shelves', async ({ page }) => {
    const rows = page.getByTestId('shelf-rows');
    await drag(page, page.getByTestId('field-category'), await endOf(rows));
    await drag(page, page.getByTestId('field-segment'), await endOf(rows));
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['category', 'segment']);

    // Segment in front of Category
    await drag(
        page,
        rows.getByTestId('pill').nth(1),
        await before(rows.getByTestId('pill').first()),
    );
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['segment', 'category']);

    // Category over to Columns
    await drag(
        page,
        rows.getByTestId('pill').nth(1),
        await endOf(page.getByTestId('shelf-columns')),
    );
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['segment']);
    await expect.poll(() => fieldsOn(page, 'columns')).toEqual(['category']);
});

test('removes a pill by dragging it off, back to the data pane, or from its menu', async ({
    page,
}) => {
    const rows = page.getByTestId('shelf-rows');
    for (const field of ['category', 'segment', 'region']) {
        await drag(page, page.getByTestId(`field-${field}`), await endOf(rows));
    }
    await expect(rows.getByTestId('pill')).toHaveCount(3);

    // Off the shelf onto the empty sheet
    const sheet = (await page.locator('.dm-sheet').boundingBox())!;
    await drag(page, rows.getByTestId('pill').first(), {
        x: sheet.x + sheet.width / 2,
        y: sheet.y + sheet.height / 2,
    });
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['segment', 'region']);

    // Back to the data pane
    const pane = (await page.getByTestId('data-pane').boundingBox())!;
    await drag(page, rows.getByTestId('pill').first(), { x: pane.x + 120, y: pane.y + 300 });
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['region']);

    // From the pill menu
    await rows.getByTestId('pill').first().click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual([]);
});

test('undo and redo with the keyboard', async ({ page }) => {
    const rows = page.getByTestId('shelf-rows');
    await drag(page, page.getByTestId('field-category'), await endOf(rows));
    await drag(page, page.getByTestId('field-segment'), await endOf(rows));
    await drag(
        page,
        rows.getByTestId('pill').nth(1),
        await before(rows.getByTestId('pill').first()),
    );
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['segment', 'category']);

    await page.keyboard.press('Control+z');
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['category', 'segment']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['category']);

    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['category', 'segment']);
    await page.keyboard.press('Meta+Shift+z');
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['segment', 'category']);

    // Undo history also covers the toolbar buttons
    await page.getByRole('button', { name: /^Undo Move Segment/ }).click();
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['category', 'segment']);
});

test('pill menu changes aggregation and discrete / continuous', async ({ page }) => {
    const columns = page.getByTestId('shelf-columns');
    await drag(page, page.getByTestId('field-sales'), await endOf(columns));
    const pill = columns.getByTestId('pill');

    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Average' }).click();
    await expect(pill).toHaveText('AVG(Sales)');

    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Discrete' }).click();
    await expect(pill).toHaveClass(/is-discrete/);
    expect((await sheetSpec(page)).columns[0]).toMatchObject({
        aggregation: 'avg',
        kind: 'discrete',
    });

    // Keyboard: Enter opens the menu, Escape closes it again
    await pill.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(pill).toBeFocused();
});

// Space picks up. dnd-kit starts listening for arrow keys in a setTimeout after pickup, so
// wait for one timer of our own (timers run in order) before pressing the next key.
async function pickUp(page: Page, item: Locator) {
    await item.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('[data-ghost]')).toBeVisible();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
}

test('drags with the keyboard', async ({ page }) => {
    // Region: ArrowDown steps to Columns, then to Rows; Space drops
    await pickUp(page, page.getByTestId('field-region'));
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('shelf-columns')).toHaveAttribute('data-drop', 'over');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('shelf-rows')).toHaveAttribute('data-drop', 'over');
    await page.keyboard.press('Space');
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual(['region']);

    // The pill on Rows: pick up, step back to Columns, drop
    await pickUp(page, page.getByTestId('shelf-rows').getByTestId('pill'));
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('shelf-columns')).toHaveAttribute('data-drop', 'over');
    await page.keyboard.press('Space');
    await expect.poll(() => fieldsOn(page, 'columns')).toEqual(['region']);
    await expect.poll(() => fieldsOn(page, 'rows')).toEqual([]);

    // Escape cancels
    await pickUp(page, page.getByTestId('field-segment'));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-ghost]')).toHaveCount(0);
    await expect.poll(() => fieldsOn(page, 'columns')).toEqual(['region']);

    // Delete takes a focused pill off
    await page.getByTestId('shelf-columns').getByTestId('pill').focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => fieldsOn(page, 'columns')).toEqual([]);
});

test('refuses a measure on Pages and shows where a drop will land', async ({ page }) => {
    const pages = page.getByTestId('shelf-pages');
    const field = (await page.getByTestId('field-sales').boundingBox())!;
    const target = (await pages.boundingBox())!;

    await page.mouse.move(field.x + 12, field.y + field.height / 2);
    await page.mouse.down();
    await page.mouse.move(field.x + 24, field.y + 4, { steps: 4 });
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await expect(pages).toHaveAttribute('data-drop', 'over-reject');
    await expect(page.getByTestId('shelf-columns')).toHaveAttribute('data-drop', 'accepts');
    await page.mouse.up();
    expect((await sheetSpec(page)).columns).toEqual([]);

    // A dimension is welcome on Pages, with an insertion line while hovering
    const region = (await page.getByTestId('field-region').boundingBox())!;
    await page.mouse.move(region.x + 12, region.y + region.height / 2);
    await page.mouse.down();
    await page.mouse.move(region.x + 24, region.y + 4, { steps: 4 });
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await expect(pages).toHaveAttribute('data-drop', 'over');
    await page.mouse.up();
    await expect(pages.getByTestId('pill')).toHaveText(['Region']);
});
