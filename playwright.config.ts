import { defineConfig, devices } from '@playwright/test';

// E2E_PORT lets parallel checkouts each run their own preview server
const port = Number(process.env.E2E_PORT ?? 4173);

export default defineConfig({
    testDir: './tests/e2e',
    testMatch: '**/*.spec.ts',
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
    use: {
        baseURL: `http://localhost:${port}`,
        // Never open browser windows, also not locally
        headless: true,
        trace: 'on-first-retry',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], headless: true } }],
    // Test against the production build, the same thing users get
    webServer: {
        command: `pnpm build && pnpm preview --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
    },
});
