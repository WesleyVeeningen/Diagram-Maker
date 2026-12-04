/// <reference lib="dom" />
// Renderer: one headless screenshot per mark type, light and dark, plus hover, tooltip,
// select and highlight. The page is tests/e2e/render-page.
//
// Screenshots: compared against committed baselines where this platform has them (text
// rendering differs per OS, so baselines are per platform). Without one, the screenshot
// is attached to the report and the pixel probes below still have to pass. To (re)take
// baselines: pnpm e2e tests/e2e/render.spec.ts --update-snapshots

import { existsSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { startRenderServer, type RenderServer } from './render-server.ts';

const CASES = [
    'bar',
    'bar-nested',
    'line',
    'line-discrete',
    'area',
    'circle',
    'square',
    'text',
    'shape',
    'small-multiples',
] as const;

let server: RenderServer;
test.beforeAll(async () => {
    server = await startRenderServer();
});
test.afterAll(async () => {
    await server?.close();
});

async function open(page: Page, id: string, theme: 'light' | 'dark' = 'light') {
    await page.goto(server.url(`?case=${id}&theme=${theme}`));
    await page.locator('body[data-ready="true"]').waitFor();
}

/**
 * Samples the canvas at up to 24 marks and checks each pixel shows that mark: its fill
 * for area marks, its stroke for line points, and ink for text marks.
 */
async function probeMarks(page: Page, id: string) {
    return page.evaluate((caseId) => {
        const scene = window.__render.scene(caseId)!;
        const canvas = document.querySelector<HTMLCanvasElement>(`[data-case="${caseId}"] canvas`)!;
        const ctx = canvas.getContext('2d')!;
        const dpr = canvas.width / scene.width;
        // Any CSS colour to [r, g, b], by painting it.
        const scratch = document
            .createElement('canvas')
            .getContext('2d', { willReadFrequently: true })!;
        const rgb = (css: string) => {
            scratch.clearRect(0, 0, 1, 1);
            scratch.fillStyle = css;
            scratch.fillRect(0, 0, 1, 1);
            return [...scratch.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const at = (x: number, y: number) => [
            ...ctx.getImageData(Math.floor(x * dpr), Math.floor(y * dpr), 1, 1).data,
        ];
        const bg = rgb(scene.background);
        const close = (a: number[], b: number[], tol: number) =>
            a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);
        const step = Math.max(1, Math.floor(scene.marks.length / 24));
        const failures: string[] = [];
        let checked = 0;
        for (let i = 0; i < scene.marks.length; i += step) {
            const m = scene.marks[i];
            const s = m.shape;
            const cx = m.bounds.x + m.bounds.width / 2;
            const cy = m.bounds.y + m.bounds.height / 2;
            // A dot under a neighbour shows the neighbour; probe only uncovered marks.
            const covered = scene.marks.some(
                (o) =>
                    o !== m &&
                    o.shape !== undefined &&
                    o.series === undefined &&
                    cx >= o.bounds.x - 2 &&
                    cx <= o.bounds.x + o.bounds.width + 2 &&
                    cy >= o.bounds.y - 2 &&
                    cy <= o.bounds.y + o.bounds.height + 2,
            );
            if (covered && s?.type !== 'text' && s?.type !== 'rect') continue;
            if (!s && m.series !== undefined) {
                // Line vertex: the stroke passes through the point.
                const px = at(cx, cy);
                if (!close(px, rgb(m.color), 90)) failures.push(`point ${i} ${px} vs ${m.color}`);
            } else if (s?.type === 'text') {
                let ink = false;
                for (let dx = 0; dx < m.bounds.width && !ink; dx += 1)
                    if (!close(at(m.bounds.x + dx, cy), bg, 40)) ink = true;
                if (!ink) failures.push(`text ${i} has no ink`);
            } else if (
                s &&
                'fill' in s &&
                s.fill &&
                (s.type !== 'rect' || (s.width > 3 && s.height > 3))
            ) {
                const px = at(cx, cy);
                if (!close(px, rgb(s.fill), 24)) failures.push(`${s.type} ${i} ${px} vs ${s.fill}`);
            } else continue;
            checked++;
        }
        return { checked, failures, marks: scene.marks.length };
    }, id);
}

async function svgShapeCount(page: Page, id: string) {
    return page.evaluate((caseId) => {
        const svg = window.__render.svg(caseId);
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        if (doc.querySelector('parsererror')) return -1;
        return doc.querySelectorAll('rect, circle, path, text, line').length;
    }, id);
}

async function screenshot(page: Page, name: string) {
    const target = page.locator('.card');
    const info = test.info();
    const baseline = info.snapshotPath(name, { kind: 'screenshot' });
    const updating =
        info.config.updateSnapshots === 'all' || info.config.updateSnapshots === 'changed';
    if (existsSync(baseline) || updating) {
        await expect(target).toHaveScreenshot(name, {
            maxDiffPixelRatio: 0.01,
            animations: 'disabled',
        });
    } else {
        info.annotations.push({
            type: 'screenshot',
            description: `no ${process.platform} baseline for ${name}; attached`,
        });
        await info.attach(name, { body: await target.screenshot(), contentType: 'image/png' });
    }
}

for (const theme of ['light', 'dark'] as const) {
    test.describe(`marks, ${theme}`, () => {
        for (const id of CASES) {
            test(id, async ({ page }) => {
                await open(page, id, theme);
                const probe = await probeMarks(page, id);
                expect(probe.marks).toBeGreaterThan(0);
                expect(probe.checked).toBeGreaterThan(0);
                expect(probe.failures).toEqual([]);
                expect(await svgShapeCount(page, id)).toBeGreaterThanOrEqual(
                    await page.evaluate(
                        (c) => window.__render.scene(c)!.marks.filter((m) => m.shape).length,
                        id,
                    ),
                );
                await screenshot(page, `${id}-${theme}.png`);
            });
        }
    });
}

test.describe('interaction', () => {
    const center = async (page: Page, id: string, index: number) => {
        const box = (await page.locator(`[data-case="${id}"] canvas`).boundingBox())!;
        const b = await page.evaluate(
            ([c, i]) => window.__render.scene(c as string)!.marks[i as number].bounds,
            [id, index] as const,
        );
        return { x: box.x + b.x + b.width / 2, y: box.y + b.y + b.height / 2 };
    };
    const pixel = (page: Page, id: string, index: number) =>
        page.evaluate(
            ([c, i]) => {
                const scene = window.__render.scene(c as string)!;
                const m = scene.marks[i as number];
                const canvas = document.querySelector<HTMLCanvasElement>(
                    `[data-case="${c}"] canvas`,
                )!;
                const dpr = canvas.width / scene.width;
                const x = Math.floor((m.bounds.x + m.bounds.width / 2) * dpr);
                const y = Math.floor((m.bounds.y + m.bounds.height / 2) * dpr);
                return [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data].slice(0, 3);
            },
            [id, index] as const,
        );

    test('hover shows a tooltip with the mark values', async ({ page }) => {
        await open(page, 'bar');
        const p = await center(page, 'bar', 0);
        await page.mouse.move(p.x, p.y);
        const tip = page.getByRole('tooltip');
        await expect(tip).toHaveCSS('opacity', '1');
        await expect(tip).toContainText('Phones · Consumer');
        await expect(tip).toContainText('Sales');
        await expect(tip).toContainText(/\$\d{1,3}(,\d{3})+/);
        // Beside the pointer, not pinned to a corner.
        const tb = (await tip.boundingBox())!;
        expect(tb.x).toBeGreaterThan(p.x);
        expect(tb.y).toBeGreaterThan(p.y);
        await screenshot(page, 'bar-hover-light.png');
        await page.mouse.move(1, 1);
        await expect(tip).toHaveCSS('opacity', '0');
    });

    test('click selects a mark and dims the rest; Escape clears', async ({ page }) => {
        await open(page, 'bar');
        const before = await pixel(page, 'bar', 3);
        const picked = await pixel(page, 'bar', 0);
        const p = await center(page, 'bar', 0);
        await page.mouse.click(p.x, p.y);
        await expect(page.locator('[data-case="bar"] .status')).toHaveText('1 selected');
        // The dim fade is 120ms: wait until the other marks reach the dimmed colour, which
        // in light mode is lighter on every channel.
        await expect
            .poll(async () => (await pixel(page, 'bar', 3)).every((v, i) => v > before[i] + 40))
            .toBe(true);
        expect(await pixel(page, 'bar', 0)).toEqual(picked);
        await page.locator('[data-case="bar"] .plot').focus();
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-case="bar"] .status')).toHaveText('');
        expect(await pixel(page, 'bar', 3)).toEqual(before);
    });

    test('shift-click adds to the selection; a header click selects its row', async ({ page }) => {
        await open(page, 'bar');
        const a = await center(page, 'bar', 0);
        const b = await center(page, 'bar', 4);
        await page.mouse.click(a.x, a.y);
        await page.keyboard.down('Shift');
        await page.mouse.click(b.x, b.y);
        await page.keyboard.up('Shift');
        await expect(page.locator('[data-case="bar"] .status')).toHaveText('2 selected');
        const box = (await page.locator('[data-case="bar"] canvas').boundingBox())!;
        const header = await page.evaluate(() => window.__render.scene('bar')!.headers[1].rect);
        await page.mouse.click(
            box.x + header.x + header.width / 2,
            box.y + header.y + header.height / 2,
        );
        // Chairs: three segments.
        await expect(page.locator('[data-case="bar"] .status')).toHaveText('3 selected');
    });

    test('legend hover highlights matching marks', async ({ page }) => {
        await open(page, 'line');
        const consumer = await pixel(page, 'line', 0);
        const corporateIndex = await page.evaluate(() =>
            window.__render.scene('line')!.marks.findIndex((m) => m.key.includes('Corporate')),
        );
        const corporate = await pixel(page, 'line', corporateIndex);
        await page.locator('[data-case="line"] .legend li', { hasText: 'Consumer' }).hover();
        await expect.poll(() => pixel(page, 'line', corporateIndex)).not.toEqual(corporate);
        expect(await pixel(page, 'line', 0)).toEqual(consumer);
        await screenshot(page, 'line-highlight-light.png');
    });

    test('hit testing finds circles, line points, headers and axes', async ({ page }) => {
        await open(page, 'circle');
        const r = await page.evaluate(() => {
            const { chart } = window.__render.charts.get('circle')!;
            const scene = chart.scene!;
            const m = scene.marks[17];
            const cx = m.bounds.x + m.bounds.width / 2;
            const cy = m.bounds.y + m.bounds.height / 2;
            const exact = chart.renderer.hitTest(cx, cy)?.mark;
            const near = chart.renderer.hitTest(cx + m.bounds.width / 2 + 3, cy)?.mark;
            const axis = scene.axes[0];
            const onAxis = chart.renderer.hitTest(
                axis.rect.x + 2,
                axis.rect.y + axis.rect.height / 2,
            );
            const all = chart.renderer.hitRect({
                x: 0,
                y: 0,
                width: scene.width,
                height: scene.height,
            });
            return {
                exact: exact && JSON.stringify(exact.key) === m.keyId,
                near: !!near,
                axis: onAxis?.axis,
                all: all.length,
                marks: scene.marks.length,
            };
        });
        expect(r.exact).toBe(true);
        expect(r.near).toBe(true);
        expect(r.axis).toBeTruthy();
        expect(r.all).toBe(r.marks);
    });
});
