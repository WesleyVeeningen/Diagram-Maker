// Builds a test page (tests/e2e/export-page by default) and serves it, like
// render-server.ts does for the renderer page. The build copies public/, so the page gets
// the DuckDB extensions the app serves.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, preview, type PreviewServer } from 'vite';

export const EXPORT_PAGE = 'tests/e2e/export-page/index.html';

export interface ExportServer {
    url: string;
    close(): Promise<void>;
}

export async function startExportServer(page: string = EXPORT_PAGE): Promise<ExportServer> {
    const root = resolve(import.meta.dirname, '../..');
    const outDir = await mkdtemp(join(tmpdir(), 'dm-export-'));
    await build({
        root,
        logLevel: 'error',
        build: { outDir, emptyOutDir: true, rollupOptions: { input: join(root, page) } },
    });
    const server: PreviewServer = await preview({
        root,
        logLevel: 'error',
        build: { outDir },
        preview: { port: 0, host: '127.0.0.1', open: false },
    });
    return {
        url: `${server.resolvedUrls!.local[0]}${page}`,
        async close() {
            await server.close();
            await rm(outDir, { recursive: true, force: true });
        },
    };
}
