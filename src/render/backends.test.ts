import { describe, expect, it } from 'vitest';
import { targetAlpha } from './canvas.ts';
import { cubicBezier, parseCubicBezier } from './ease.ts';
import { renderCases } from './fixtures.ts';
import { axisScale } from './axes.ts';
import { compact, fitText, formatValue, approxMeasure, tickFormatter } from './format.ts';
import { buildHitIndex } from './hit.ts';
import { buildScene } from './scene.ts';
import { escapeXml, toSVG } from './svg.ts';
import { testTheme } from './testing.ts';
import type { Axis } from './types.ts';

const size = { width: 640, height: 400 };
const scene = (id: string) => {
    const c = renderCases().find((x) => x.id === id)!;
    return buildScene(c.layout, c.rows, c.encoding, { theme: testTheme, size });
};
const center = (b: { x: number; y: number; width: number; height: number }) =>
    [b.x + b.width / 2, b.y + b.height / 2] as const;

describe('toSVG', () => {
    it.each(renderCases().map((c) => c.id))('%s parses as SVG with every mark in it', (id) => {
        const s = scene(id);
        const svg = toSVG(s);
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 640 400');
        const shapes = doc.querySelectorAll('rect, circle, path, text, line').length;
        expect(shapes).toBeGreaterThanOrEqual(s.marks.filter((m) => m.shape).length);
    });

    it('draws data-end rounding as a path and dims unselected marks', () => {
        const s = scene('bar');
        const plain = toSVG(s);
        expect(plain).toMatch(/<path d="M[^"]+A4,4 0 0 1/);
        const picked = toSVG(s, { selection: [s.marks[0].key] });
        expect(picked.match(/opacity="0.22"/g)).toHaveLength(s.marks.length - 1);
    });

    it('escapes text', () => {
        expect(escapeXml(`<a & "b">`)).toBe('&lt;a &amp; &quot;b&quot;&gt;');
    });
});

describe('targetAlpha', () => {
    it('dims everything not selected or highlighted', () => {
        const s = scene('bar');
        expect([...targetAlpha(s, {})].every((v) => v === 1)).toBe(true);
        const a = targetAlpha(s, { selection: [s.marks[0].key], highlight: [s.marks[5].key] });
        expect(a[0]).toBe(1);
        expect(a[5]).toBe(1);
        expect(a[1]).toBeCloseTo(0.22);
    });
});

describe('hit testing', () => {
    it('finds the bar under the pointer, then headers, then axes', () => {
        const s = scene('bar');
        const hit = buildHitIndex(s);
        const m = s.marks[4];
        expect(hit.hitTest(...center(m.bounds))?.mark).toBe(m);
        const h = s.headers[2];
        expect(hit.hitTest(...center(h.rect))?.header).toEqual(h.key);
        const ax = s.axes[0];
        expect(hit.hitTest(ax.rect.x + 4, ax.rect.y + 4)?.axis).toBe(ax.id);
        expect(hit.hitTest(-50, -50)).toBeNull();
    });

    it('catches small points from nearby and picks the nearest', () => {
        const s = scene('circle');
        const hit = buildHitIndex(s);
        const m = s.marks[42];
        const [x, y] = center(m.bounds);
        const found = hit.hitTest(x + m.bounds.width / 2 + 4, y)!.mark!;
        const dist = (b: typeof m.bounds) =>
            Math.hypot(center(b)[0] - (x + m.bounds.width / 2 + 4), center(b)[1] - y);
        expect(dist(found.bounds)).toBeLessThanOrEqual(dist(m.bounds));
    });

    it('selects by rectangle', () => {
        const s = scene('square');
        const hit = buildHitIndex(s);
        const first = s.panes[0].rect;
        expect(hit.hitRect({ x: first.x + 2, y: first.y + 2, width: 4, height: 4 })).toEqual([
            s.marks[0],
        ]);
        expect(hit.hitRect({ x: 0, y: 0, width: size.width, height: size.height })).toHaveLength(
            s.marks.length,
        );
    });
});

describe('format', () => {
    it('formats values', () => {
        expect(formatValue(96184, 'currency')).toBe('$96,184');
        expect(formatValue(-1200.5, 'currency')).toBe('-$1,201');
        expect(formatValue(0.081, 'percent')).toBe('8.1%');
        expect(formatValue('2026-03-01', 'month')).toBe('Mar 2026');
        expect(formatValue('2026-03-01', { time: '%b' })).toBe('Mar');
        expect(formatValue(null)).toBe('Null');
        expect(formatValue(2024, { d3: 'd' })).toBe('2024');
        expect(compact(2_400_000_000)).toBe('2.4B');
    });

    it('writes date parts without a thousands separator', () => {
        expect(formatValue(2023)).toBe('2,023');
        expect(formatValue(2023, 'integer')).toBe('2023');
        expect(formatValue(12, 'integer')).toBe('12');
        expect(formatValue(2023.5, 'integer')).toBe('2023.5');
        expect(formatValue(null, 'integer')).toBe('Null');
        // Tick labels stay plain even past 10,000, where other axes go compact
        expect(tickFormatter(20_000, 'integer')(10_500)).toBe('10500');
    });

    it('ticks a date part axis on whole numbers only', () => {
        const axis: Axis = {
            id: 'x',
            field: 'year',
            orientation: 'x',
            domain: [2023, 2024],
            sharedBy: 'column',
        };
        const scale = axisScale(axis, { format: 'integer' }, 800, approxMeasure, '400 11px sans');
        expect(scale.ticks.map((t) => t.label)).toEqual(['2023', '2024']);
        const plain = axisScale(axis, undefined, 800, approxMeasure, '400 11px sans');
        expect(plain.ticks.length).toBeGreaterThan(2);
    });

    it('fits text with an ellipsis', () => {
        const font = '400 12px sans-serif';
        expect(fitText('Office Supplies', 1000, font, approxMeasure)).toBe('Office Supplies');
        const short = fitText('Office Supplies', 50, font, approxMeasure);
        expect(short.endsWith('…')).toBe(true);
        expect(approxMeasure(short, font)).toBeLessThanOrEqual(50);
    });
});

describe('cubicBezier', () => {
    it('matches the curve ends and solves for x', () => {
        const e = cubicBezier(...parseCubicBezier('cubic-bezier(0.165, 0.84, 0.44, 1)'));
        expect(e(0)).toBe(0);
        expect(e(1)).toBe(1);
        expect(e(0.5)).toBeGreaterThan(0.85);
        const linear = cubicBezier(...parseCubicBezier('linear'));
        expect(linear(0.3)).toBeCloseTo(0.3, 4);
    });
});
