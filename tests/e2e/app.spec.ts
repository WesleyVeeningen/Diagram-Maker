import { expect, test } from '@playwright/test';

test('app loads and shows the title', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Diagram Maker' })).toBeVisible();
});
