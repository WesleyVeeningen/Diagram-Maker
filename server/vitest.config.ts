// Server tests: `pnpm test:server`. Node environment, no browser. The Postgres tests need
// DM_TEST_PG_HOST (see test/pg.ts) and are skipped without it; the rest always run.
import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        root: import.meta.dirname,
        include: ['test/**/*.test.ts'],
        environment: 'node',
        globalSetup: ['test/globalSetup.ts'],
        testTimeout: 30_000,
        hookTimeout: 60_000,
    },
});
