// @vitest-environment node
// Page layout for the PDF export. svg2pdf.js needs a real browser DOM, so the PDF itself is
// made and checked in tests/e2e/export.spec.ts.
import type { Scene } from '../render/index.ts';
import { pageLayout, PT_PER_PX, toPDF } from './pdf.ts';

describe('pageLayout', () => {
    const scene = { width: 800, height: 400 } as Scene;

    it('turns A4 to landscape for a wide chart and fits it inside the margins', () => {
        const layout = pageLayout(scene, false);
        expect(layout.orientation).toBe('landscape');
        expect(layout.page).toEqual([841.89, 595.28]);
        const { chart } = layout;
        expect(chart.width / chart.height).toBeCloseTo(2);
        expect(chart.x).toBeGreaterThanOrEqual(36);
        expect(chart.x + chart.width).toBeLessThanOrEqual(841.89 - 36 + 1e-9);
        expect(chart.y + chart.height).toBeLessThanOrEqual(595.28 - 36 + 1e-9);
        // Centred across
        expect(chart.x - 36).toBeCloseTo(841.89 - 36 - (chart.x + chart.width));
    });

    it('takes letter, a fixed orientation, a margin and room for a title', () => {
        const layout = pageLayout(scene, true, {
            pageSize: 'letter',
            orientation: 'portrait',
            margin: 50,
        });
        expect(layout.page).toEqual([612, 792]);
        expect(layout.chart.width).toBeCloseTo(612 - 100);
        expect(layout.title).toEqual({ x: 50, y: 50 });
        expect(layout.chart.y).toBe(50 + 24);
    });

    it('fit: a page the size of the chart, at 0.75 pt per px', () => {
        const layout = pageLayout(scene, false, { pageSize: 'fit' });
        expect(layout.page).toEqual([800 * PT_PER_PX, 400 * PT_PER_PX]);
        expect(layout.chart).toEqual({ x: 0, y: 0, width: 600, height: 300 });
    });
});

describe('toPDF', () => {
    it('refuses an empty page list', async () => {
        await expect(toPDF([])).rejects.toThrow('at least one page');
    });
});
