/// <reference lib="dom" />
// Export in headless Chromium: PNG, SVG, PDF and the download, on scenes from the real
// pipeline (src/spec/examples → compile → DuckDB → assemble → fromPaneGrid → buildScene),
// built here in Node and handed to tests/e2e/export-page.

import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { unzlibSync } from 'fflate';
import { exampleSheet, sheetScenes } from '../../src/export/testing.ts';
import type { Scene } from '../../src/render/index.ts';
import { startExportServer, type ExportServer } from './export-server.ts';

let server: ExportServer;
let bar: Scene;
let scatter: Scene;
let stacked: Scene;
let table: Scene;

test.beforeAll(async () => {
    server = await startExportServer();
    [bar, scatter, stacked, table] = await sheetScenes(
        ['ex1', 'ex6', 'ex8', 'ex2'].map(exampleSheet),
    );
});
test.afterAll(async () => {
    await server?.close();
});

async function open(page: Page) {
    await page.goto(server.url);
    await page.locator('body[data-ready="true"]').waitFor({ state: 'attached' });
}

/** The middle of the first bar, and its fill as [r, g, b]. */
function firstBar(scene: Scene) {
    const mark = scene.marks.find((m) => m.shape?.type === 'rect')!;
    const { x, y, width, height } = mark.bounds;
    const hex = mark.color.replace('#', '');
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    const rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    return { point: { x: x + width / 2, y: y + height / 2 }, rgb };
}

function pngSize(data: string) {
    const bytes = Buffer.from(data, 'base64');
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR');
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The PDF as text, with every Flate stream inflated so its drawing operators show. */
function pdfText(data: string): string {
    const bytes = Buffer.from(data, 'base64');
    const raw = bytes.toString('latin1');
    let out = raw;
    for (const match of raw.matchAll(/\/FlateDecode[^]*?stream\r?\n/g)) {
        const start = match.index + match[0].length;
        const end = raw.indexOf('endstream', start);
        try {
            out += '\n' + Buffer.from(unzlibSync(bytes.subarray(start, end))).toString('latin1');
        } catch {
            // Not a zlib stream: skip it
        }
    }
    return out;
}

/** The base fonts the page content actually sets text in (every PDF lists all 14). */
function usedFonts(text: string): Set<string> {
    const baseFont = new Map(
        [...text.matchAll(/(\d+) 0 obj\s*<<[^>]*?\/BaseFont\s*\/([\w-]+)/g)].map((m) => [
            m[1],
            m[2],
        ]),
    );
    const byName = new Map(
        [...text.matchAll(/\/(F\d+) (\d+) 0 R/g)].map((m) => [m[1], baseFont.get(m[2])]),
    );
    return new Set([...text.matchAll(/\/(F\d+) [\d.]+ Tf/g)].map((m) => byName.get(m[1])!));
}

test.describe('PNG', () => {
    for (const scale of [1, 2, 3]) {
        test(`scale ${scale} gives ${scale}× the scene's pixels`, async ({ page }) => {
            await open(page);
            const { point, rgb } = firstBar(bar);
            const out = await page.evaluate(([scene, s, p]) => window.__export.png(scene, s, p), [
                bar,
                scale,
                point,
            ] as const);
            expect(out.type).toBe('image/png');
            const size = { width: bar.width * scale, height: bar.height * scale };
            expect(pngSize(out.data)).toEqual(size);
            expect(out.decoded).toEqual(size);
            // The bar is drawn in its colour
            expect(out.probe.slice(0, 3)).toEqual(rgb);
            expect(out.probe[3]).toBe(255);
        });
    }

    test('defaults to 2× for HiDPI', async ({ page }) => {
        await open(page);
        const out = await page.evaluate(
            ([scene]) => window.__export.png(scene, undefined, { x: 1, y: 1 }),
            [scatter] as const,
        );
        expect(pngSize(out.data)).toEqual({ width: scatter.width * 2, height: scatter.height * 2 });
    });

    test('a scale too big for a canvas is lowered to the largest that fits', async ({ page }) => {
        await open(page);
        const out = await page.evaluate(
            ([scene]) => window.__export.png(scene, 100, { x: 1, y: 1 }),
            [bar] as const,
        );
        const size = pngSize(out.data);
        expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(16_384);
        expect(size.width / size.height).toBeCloseTo(bar.width / bar.height, 2);
    });
});

test.describe('SVG', () => {
    for (const [name, scene] of [
        ['bar', () => bar],
        ['stacked bar with legend', () => stacked],
    ] as const) {
        test(`${name}: opens as an image on its own and draws the marks`, async ({ page }) => {
            await open(page);
            const { point, rgb } = firstBar(scene());
            const out = await page.evaluate(([s, p]) => window.__export.svg(s, p), [
                scene(),
                point,
            ] as const);
            expect(out.type).toBe('image/svg+xml;charset=utf-8');
            expect({ width: out.width, height: out.height }).toEqual({
                width: scene().width,
                height: scene().height,
            });
            expect(out.pixel.slice(0, 3)).toEqual(rgb);
        });
    }
});

test.describe('PDF', () => {
    test('a vector PDF: paths and text, no images', async ({ page }) => {
        await open(page);
        const out = await page.evaluate(
            ([scene]) => window.__export.pdf(scene, { pageSize: 'a4', title: 'Bar chart' }),
            [bar] as const,
        );
        expect(out.type).toBe('application/pdf');
        const raw = Buffer.from(out.data, 'base64').toString('latin1');
        expect(raw.startsWith('%PDF-')).toBe(true);
        expect(raw.trimEnd().endsWith('%%EOF')).toBe(true);
        const text = pdfText(out.data);
        expect(text).not.toMatch(/\/Subtype\s*\/Image/);
        // Path construction (m, l) or rectangles (re), then fills (f)
        expect(text).toMatch(/[\d.-]+ [\d.-]+ m\s/);
        expect(text).toMatch(/[\d.-]+ [\d.-]+ l\s/);
        expect(text).toMatch(/\sf\*?\s/);
        // Labels are real text, set in Helvetica (bold for 600+), never the Times fallback
        expect([...usedFonts(text)].sort()).toEqual(['Helvetica']);
        expect(text).toMatch(/\(Furniture\)\s*Tj/);
        expect(text).toMatch(/\/Title\s*\(Bar chart\)/);
        // Landscape A4 for a wide chart
        const box = text
            .match(/\/MediaBox\s*\[([^\]]+)\]/)![1]
            .trim()
            .split(/\s+/)
            .map(Number);
        expect(box[2]).toBeCloseTo(841.89, 2);
        expect(box[3]).toBeCloseTo(595.28, 2);
    });

    test('several scenes, one page each, sized to fit', async ({ page }) => {
        await open(page);
        const pages = [
            { scene: bar, title: 'Bars' },
            { scene: scatter, title: 'Scatter' },
            { scene: table },
        ];
        const out = await page.evaluate(([p]) => window.__export.pdf(p, { pageSize: 'fit' }), [
            pages,
        ] as const);
        const text = pdfText(out.data);
        const boxes = [...text.matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map((m) =>
            m[1].trim().split(/\s+/).map(Number),
        );
        expect(boxes).toHaveLength(3);
        expect(boxes[2][2]).toBeCloseTo(table.width * 0.75, 1);
        expect(boxes[2][3]).toBeCloseTo(table.height * 0.75, 1);
        expect(boxes[0][3]).toBeCloseTo(bar.height * 0.75 + 24, 1);
        expect(text).toMatch(/\(Scatter\)\s*Tj/);
    });
});

test('download saves the file under a safe name, with formulas made inert', async ({ page }) => {
    await open(page);
    const rows = [
        { city: 'Łódź', product: 'Monitor 27" 4K', sales: 329 },
        { city: null, product: 'Desk Lamp, Brass', sales: 0.1 },
        // Formula injection (#60): the text gets an apostrophe, the negative number doesn't
        { city: '=HYPERLINK("http://evil.example")', product: '-', sales: -12.5 },
    ];
    const [file] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(([r]) => window.__export.downloadCsv(r, 'Sales: by/city.csv'), [
            rows,
        ] as const),
    ]);
    expect(file.suggestedFilename()).toBe('Sales- by-city.csv');
    const bytes = await readFile((await file.path())!);
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(bytes.subarray(3).toString('utf8')).toBe(
        'city,product,sales\r\nŁódź,"Monitor 27"" 4K",329\r\n,"Desk Lamp, Brass",0.1\r\n' +
            '"\'=HYPERLINK(""http://evil.example"")",\'-,-12.5\r\n',
    );
});
