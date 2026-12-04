// The calc editor end to end (#22): open orders.csv, create Profit Ratio with the formula
// editor, drag it into the view, and check the bars the renderer drew against
// fixtures/expected/profit-ratio-by-category.json. Values come from the renderer's scene
// (window.__dmView), so the test checks what is on screen.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

interface ProfitRatio {
    category: string;
    profit_ratio: number;
}

const expected = (
    JSON.parse(
        readFileSync(
            path.resolve(
                import.meta.dirname,
                '../../fixtures/expected/profit-ratio-by-category.json',
            ),
            'utf8',
        ),
    ) as { result: ProfitRatio[] }
).result;

// Bar value per category from the scene, once `count` bars are drawn
async function barsByCategory(page: Page, count: number) {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const scene = window.__dmView?.scene();
                const state = window.__dmView?.state();
                return state?.phase === 'ready' && scene?.markType === 'bar'
                    ? scene.marks.length
                    : -1;
            }),
        )
        .toBe(count);
    const bars = await page.evaluate(() => {
        const input = window.__dmView!.state()!.view!.input;
        const field = input.layout.axes[0]!.field;
        return window.__dmView!.scene()!.marks.map((mark) => ({
            category: String(mark.key[0]),
            value: Number(input.rows[mark.row][field]),
        }));
    });
    return new Map(bars.map((bar) => [bar.category, bar.value]));
}

const editor = (page: Page) => page.getByTestId('calc-editor');
const formula = (page: Page) => page.getByTestId('calc-formula');

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openOrders(page);
});

test('Profit Ratio from the calc editor matches the expected ratios per category', async ({
    page,
}) => {
    await page.getByTestId('create-calc').click();
    await expect(editor(page)).toBeVisible();
    // The name starts selected, so typing replaces it
    await page.keyboard.type('Profit Ratio');
    await expect(page.getByTestId('calc-name')).toHaveValue('Profit Ratio');

    // Autocomplete: "SU" offers SUM, Enter takes it, and "[Pro" offers Profit
    await formula(page).click();
    await page.keyboard.type('SU');
    await expect(page.getByTestId('calc-completions')).toContainText('SUM');
    await page.keyboard.press('Enter');
    await expect(formula(page)).toHaveValue('SUM(');
    await page.keyboard.type('[Profi');
    // Escape closes the suggestions, not the dialog; Ctrl+Space brings them back
    await expect(page.getByTestId('calc-completions')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('calc-completions')).toHaveCount(0);
    await expect(editor(page)).toBeVisible();
    await page.keyboard.press('Control+Space');
    await page
        .getByTestId('calc-completions')
        .getByRole('option', { name: /Profit/ })
        .click();
    await expect(formula(page)).toHaveValue('SUM([Profit]');
    await page.keyboard.type(') / SUM([Sales])');
    await expect(formula(page)).toHaveValue('SUM([Profit]) / SUM([Sales])');

    await expect(page.getByTestId('calc-status')).toHaveText('Valid · aggregate float measure');
    await page.getByTestId('calc-save').click();
    await expect(editor(page)).toHaveCount(0);

    // The new field is in the data pane, with the measures, ready to drag
    const field = page.getByTestId('data-pane').getByLabel('Profit Ratio, measure');
    await expect(field).toBeVisible();

    await drag(
        page,
        page.getByTestId('field-category'),
        await endOf(page.getByTestId('shelf-rows')),
    );
    await drag(page, field, await endOf(page.getByTestId('shelf-columns')));
    await expect(page.getByTestId('shelf-columns')).toContainText('Profit Ratio');

    const bars = await barsByCategory(page, expected.length);
    for (const row of expected) {
        // The fixture is rounded to 4 decimals
        expect(bars.get(row.category)).toBeCloseTo(row.profit_ratio, 4);
    }
});

test('a formula that mixes aggregate and row-level values shows the error inline', async ({
    page,
}) => {
    await page.getByTestId('create-calc').click();
    await formula(page).fill('SUM([Profit]) / [Sales]');

    const errors = page.getByTestId('calc-errors');
    await expect(errors).toContainText("Cannot mix aggregate and non-aggregate values in '/'.");
    await expect(errors).toContainText('1:1');
    await expect(page.getByTestId('calc-status')).toHaveText('1 problem');
    await expect(page.getByTestId('calc-save')).toBeDisabled();
    await expect(formula(page)).toHaveAttribute('aria-invalid', 'true');
    // The span is underlined in the formula itself
    await expect(editor(page).locator('.dm-formula-layer .is-error').first()).toBeVisible();

    // Fixing it clears the error and allows saving
    await formula(page).fill('SUM([Profit]) / SUM([Sales])');
    await expect(errors).toHaveCount(0);
    await expect(page.getByTestId('calc-save')).toBeEnabled();

    // Escape closes without adding a field
    await page.keyboard.press('Escape');
    await expect(editor(page)).toHaveCount(0);
    await expect(page.getByTestId('data-pane').getByLabel(/^Calculation 1/)).toHaveCount(0);
});
