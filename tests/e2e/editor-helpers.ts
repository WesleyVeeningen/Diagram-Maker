// Shared steps for the editor specs: open the orders fixture and drag like a person does.
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';

export const ordersCsv = path.resolve(import.meta.dirname, '../../fixtures/orders.csv');

// Opens fixtures/orders.csv through the landing's file input and waits for its fields
export async function openOrders(page: Page) {
    await page.getByTestId('open-file-input').setInputFiles(ordersCsv);
    await expect(page.getByTestId('field-region')).toBeVisible({ timeout: 20_000 });
}

// Press, move in small steps, release. Returns before the release when `release` is false,
// so a caller can time what happens after the drop.
export async function dragTo(
    page: Page,
    from: Locator,
    to: { x: number; y: number },
    release = true,
) {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 24, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 12 });
    if (release) await settle(page);
}

// Drop, wait for the ghost to settle and for dnd-kit's 50ms click guard to pass
export async function settle(page: Page) {
    await page.mouse.up();
    await expect(page.locator('[data-ghost]')).toHaveCount(0);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
}

export async function drag(page: Page, from: Locator, to: { x: number; y: number }) {
    await dragTo(page, from, to);
}

// A point on the right end of a shelf, past its last pill
export async function endOf(target: Locator) {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width - 24, y: box.y + box.height / 2 };
}

// A point just left of a pill, so the drop lands in front of it
export async function before(pill: Locator) {
    const box = (await pill.boundingBox())!;
    return { x: box.x + 2, y: box.y + box.height / 2 };
}
