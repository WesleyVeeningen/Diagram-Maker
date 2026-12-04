// Postgres end to end (#32): start the server in server/, connect through the dialog, open
// orders as an extract and live, and draw Region × SUM(Sales). Needs a real Postgres: set
// DM_TEST_PG_HOST and friends (server/test/pg.ts). Skipped without it; CI's server job
// runs it against the postgres service container. Credentials come from the environment,
// and the app logs in as the read-only role the setup makes.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../../src/ui/canvas/testHook.ts';
import { hasPostgres, setUpDatabase, type TestDatabase } from '../../server/test/pg.ts';
import { drag, dragTo, endOf, settle } from './editor-helpers.ts';

test.skip(!hasPostgres, 'Set DM_TEST_PG_HOST to run the Postgres end-to-end test');
test.describe.configure({ mode: 'serial' });

const serverPort = Number(process.env.E2E_SERVER_PORT ?? 8797);
const serverUrl = `http://127.0.0.1:${serverPort}`;
// A fresh token for this run, like the one the server prints
const token = randomBytes(32).toString('base64url');

let server: ChildProcess | undefined;
let db: TestDatabase;

async function waitForServer() {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${serverUrl}/api/health`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) return;
        } catch {
            // Not listening yet
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('The server did not start');
}

// The app's origin, as playwright.config.ts serves it
const appOrigin = `http://localhost:${process.env.E2E_PORT ?? 4173}`;

test.beforeAll(async () => {
    db = await setUpDatabase();
    server = spawn(
        process.execPath,
        [path.resolve(import.meta.dirname, '../../server/src/main.ts')],
        {
            env: {
                ...process.env,
                DM_SERVER_PORT: String(serverPort),
                DM_SERVER_TOKEN: token,
                DM_ALLOWED_ORIGINS: appOrigin,
            },
            stdio: ['ignore', 'pipe', 'inherit'],
        },
    );
    await waitForServer();
});

test.afterAll(() => {
    server?.kill();
});

function expectedSales(): { region: string; sum_sales: number }[] {
    const file = path.resolve(import.meta.dirname, '../../fixtures/expected/sales-by-region.json');
    return JSON.parse(readFileSync(file, 'utf8')).result;
}

async function connectAndOpen(page: Page, mode: 'extract' | 'live') {
    await page.goto('/');
    await expect(page.getByTestId('landing')).toBeVisible();
    await page.getByTestId('connect-postgres').click();
    const dialog = page.getByTestId('connect-postgres-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByTestId('server-url').fill(serverUrl);
    await dialog.getByTestId('server-token').fill(token);
    await dialog.getByTestId('pg-host').fill(db.host);
    await dialog.getByTestId('pg-port').fill(String(db.port));
    await dialog.getByTestId('pg-database').fill(db.database);
    await dialog.getByTestId('pg-user').fill(db.reader.user);
    await dialog.getByTestId('pg-password').fill(db.reader.password);
    await dialog.getByRole('button', { name: 'Connect' }).click();

    // Step 2: public is picked and its tables are listed
    const table = dialog.getByTestId('pg-table');
    await expect(table.locator('option[value="orders"]')).toHaveCount(1, { timeout: 15_000 });
    await table.selectOption('orders');
    await dialog.getByTestId(`mode-${mode}`).click();
    await dialog.getByRole('button', { name: 'Open' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('field-region')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('server-source-mode')).toHaveText(
        mode === 'live' ? 'Live' : 'Extract',
    );
}

// Region on Rows, SUM(Sales) on Columns, then the bars the renderer drew
async function salesByRegion(page: Page): Promise<Map<string, number>> {
    await drag(page, page.getByTestId('field-region'), await endOf(page.getByTestId('shelf-rows')));
    await dragTo(
        page,
        page.getByTestId('field-sales'),
        await endOf(page.getByTestId('shelf-columns')),
        false,
    );
    await settle(page);
    await page.waitForFunction(
        () => {
            const state = window.__dmView?.state();
            const scene = window.__dmView?.scene();
            return (
                state?.phase === 'ready' && scene?.markType === 'bar' && scene.marks.length === 4
            );
        },
        undefined,
        { timeout: 20_000 },
    );
    const bars = await page.evaluate(() => {
        const state = window.__dmView!.state();
        const scene = window.__dmView!.scene()!;
        const input = state.view!.input;
        const axis = input.layout.axes[0]!.field;
        return scene.marks.map((mark) => [
            String(mark.key[0]),
            Number(input.rows[mark.row]![axis]),
        ]);
    });
    return new Map(bars as [string, number][]);
}

async function savedWorkbook(page: Page): Promise<string> {
    return page.evaluate(() => {
        const editor = (window as { __dmEditor?: { getState(): { workbook: unknown } } })
            .__dmEditor;
        return JSON.stringify(editor?.getState().workbook);
    });
}

for (const mode of ['extract', 'live'] as const) {
    test(`connect, open orders as ${mode === 'live' ? 'live' : 'an extract'} and draw Region × SUM(Sales)`, async ({
        page,
    }) => {
        await connectAndOpen(page, mode);
        const bars = await salesByRegion(page);
        const want = expectedSales();
        expect([...bars.keys()]).toEqual(want.map((row) => row.region));
        for (const { region, sum_sales } of want) {
            expect(bars.get(region)).toBeCloseTo(sum_sales, 6);
        }
        // Live mode ran this view on Postgres, not on a fallback extract
        await expect(page.getByTestId('server-source-notice')).toHaveCount(0);

        // The workbook keeps a reference to the table, never a credential
        const workbook = await savedWorkbook(page);
        expect(workbook).toContain('"table":"public.orders"');
        expect(workbook).not.toContain(db.reader.password);
        expect(workbook).not.toContain(token);
        expect(workbook).not.toContain(db.reader.user);
    });
}

test('Refresh extract reads the table again', async ({ page }) => {
    await connectAndOpen(page, 'extract');
    await page.getByTestId('refresh-extract').click();
    await expect(page.getByTestId('refresh-extract')).toHaveText('Refresh extract');
    await expect(page.getByTestId('server-source-notice')).toHaveCount(0);
    const bars = await salesByRegion(page);
    expect(bars.get('West')).toBeCloseTo(6440.35, 6);
});
