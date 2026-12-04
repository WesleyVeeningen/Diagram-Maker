/// <reference lib="dom" />
// Export test page: src/export in a real browser, driven by tests/e2e/export.spec.ts.
// Scenes come in from the spec (built in Node from the real pipeline); files go back out
// as base64 so the spec can read their bytes.

import { download, toCSV, toPDF, toPNG, toSVGFile } from '../../../src/export/index.ts';
import type { PdfOptions, PdfPage } from '../../../src/export/index.ts';
import type { Scene } from '../../../src/render/index.ts';

async function base64(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** The colour at scene point (x, y) of an image, as [r, g, b, a]. */
async function pixelAt(blob: Blob, x: number, y: number, scale: number) {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return [...ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data];
}

const api = {
    async png(scene: Scene, scale: number | undefined, probe: { x: number; y: number }) {
        const blob = await toPNG(scene, scale === undefined ? {} : { scale });
        const bitmap = await createImageBitmap(blob);
        const used = bitmap.width / scene.width;
        return {
            type: blob.type,
            data: await base64(blob),
            decoded: { width: bitmap.width, height: bitmap.height },
            probe: await pixelAt(blob, probe.x, probe.y, used),
        };
    },

    /** The SVG file loaded as an image, the way another app would open it. */
    async svg(scene: Scene, probe: { x: number; y: number }) {
        const blob = toSVGFile(scene, { title: 'Export test' });
        const img = new Image();
        img.src = URL.createObjectURL(blob);
        await img.decode();
        const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const pixel = [...ctx.getImageData(probe.x, probe.y, 1, 1).data];
        return { type: blob.type, width: img.naturalWidth, height: img.naturalHeight, pixel };
    },

    async pdf(pages: Scene | PdfPage[], options: PdfOptions) {
        const blob = await toPDF(pages, options);
        return { type: blob.type, data: await base64(blob) };
    },

    downloadCsv(rows: Record<string, string | number | null>[], name: string) {
        download(toCSV(rows, { bom: true }), name);
    },
};

declare global {
    interface Window {
        __export: typeof api;
    }
}

window.__export = api;
document.body.dataset.ready = 'true';
