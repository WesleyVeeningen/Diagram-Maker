// LOD expressions end to end (#24): open orders.csv, write a FIXED calc in the calc editor,
// drag it into the view and check the bars the renderer drew against
// fixtures/expected/fixed-lod-sales-per-customer.json. Values come from the renderer's scene
// (window.__dmView), so the test checks what is on screen.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { drag, endOf, openOrders } from './editor-helpers.ts';

interface CustomerSales {
    customer_name: string;
    customer_sales: number;
}

const expected = (
    JSON.parse(
        readFileSync(
            path.resolve(
                import.meta.dirname,
                '../../fixtures/expected/fixed-lod-sales-per-customer.json',
            ),
            'utf8',
        ),
    ) as { result: CustomerSales[] }
).result;

// Bar value per header member from the scene, once `count` bars are drawn
async function barsByMember(page: Page, count: number) {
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
            member: String(mark.key[0]),
            value: Number(input.rows[mark.row][field]),
        }));
    });
    return new Map(bars.map((bar) => [bar.member, bar.value]));
}

test('a FIXED calc from the calc editor draws one total per customer', async ({ page }) => {
    await page.goto('/');
    await openOrders(page);

    await page.getByTestId('create-calc').click();
    const editor = page.getByTestId('calc-editor');
    await expect(editor).toBeVisible();
    // The name starts selected, so typing replaces it
    await page.keyboard.type('Customer Sales');
    await page.getByTestId('calc-formula').fill('{ FIXED [Customer Name] : SUM([Sales]) }');
    await expect(page.getByTestId('calc-status')).toHaveText(/^Valid/);
    await page.getByTestId('calc-save').click();
    await expect(editor).toHaveCount(0);

    const field = page.getByTestId('data-pane').getByLabel('Customer Sales, measure');
    await expect(field).toBeVisible();

    await drag(
        page,
        page.getByTestId('field-customer_name'),
        await endOf(page.getByTestId('shelf-rows')),
    );
    const columns = page.getByTestId('shelf-columns');
    await drag(page, field, await endOf(columns));

    // SUM would add the customer's total once per order line (calculations.md §4.2), so
    // read it with MIN, like the fixture does
    const pill = columns.getByTestId('pill');
    await pill.click();
    await page.getByRole('menuitemradio', { name: 'Minimum' }).click();
    await expect(pill).toHaveText('MIN(Customer Sales)');

    const bars = await barsByMember(page, expected.length);
    for (const row of expected) {
        expect(bars.get(row.customer_name)).toBeCloseTo(row.customer_sales, 2);
    }
});
