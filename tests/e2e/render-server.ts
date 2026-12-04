// Builds the renderer test page (tests/e2e/render-page) and serves it, per spec file.
// The app's own Playwright webServer serves the app build, which doesn't include this
// page, so the render specs bring their own: a production build, like the app tests use.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, preview, type PreviewServer } from 'vite';

export const PAGE = 'tests/e2e/render-page/index.html';

export interface RenderServer {
    url(query?: string): string;
    close(): Promise<void>;
}

export async function startRenderServer(): Promise<RenderServer> {
    const root = resolve(import.meta.dirname, '../..');
    const outDir = await mkdtemp(join(tmpdir(), 'dm-render-'));
    await build({
        root,
        logLevel: 'error',
        build: { outDir, emptyOutDir: true, rollupOptions: { input: join(root, PAGE) } },
    });
    const server: PreviewServer = await preview({
        root,
        logLevel: 'error',
        build: { outDir },
        preview: { port: 0, host: '127.0.0.1', open: false },
    });
    const base = server.resolvedUrls!.local[0];
    return {
        url: (query = '') => `${base}${PAGE}${query}`,
        async close() {
            await server.close();
            await rm(outDir, { recursive: true, force: true });
        },
    };
}
