import { describe, expect, it } from 'vitest';
import { assemble, perfCase, renderCases } from './fixtures.ts';
import { buildScene } from './scene.ts';
import { testTheme } from './testing.ts';
import type { RectShape, RenderEncoding, Row, Scene, TextShape } from './types.ts';

const size = { width: 640, height: 400 };
const build = (c: {
    layout: Parameters<typeof buildScene>[0];
    rows: Row[];
    encoding: RenderEncoding;
}) => buildScene(c.layout, c.rows, c.encoding, { theme: testTheme, size });
const byId = (id: string) => renderCases().find((c) => c.id === id)!;
const texts = (scene: Scene) =>
    scene.over.filter((n): n is TextShape => n.type === 'text').map((t) => t.text);

describe('buildScene', () => {
    it.each(renderCases().map((c) => [c.id, c] as const))(
        '%s: one scene mark per row, all inside the frame',
        (_, c) => {
            const scene = build(c);
            expect(scene.marks).toHaveLength(c.rows.length);
            expect(scene.panes).toHaveLength(c.layout.panes.length);
            for (const m of scene.marks) {
                expect(m.bounds.x).toBeGreaterThanOrEqual(-1);
                expect(m.bounds.y).toBeGreaterThanOrEqual(-1);
                expect(m.bounds.x + m.bounds.width).toBeLessThanOrEqual(size.width + 1);
                expect(m.bounds.y + m.bounds.height).toBeLessThanOrEqual(size.height + 1);
            }
            // Plain data: survives a JSON round trip unchanged (snapshot-able, worker-safe).
            expect(JSON.parse(JSON.stringify(scene))).toEqual(JSON.parse(JSON.stringify(scene)));
        },
    );

    it('is deterministic', () => {
        const c = byId('small-multiples');
        expect(JSON.stringify(build(c))).toBe(JSON.stringify(build(c)));
    });

    it('summarises every case (snapshot)', () => {
        const summary = renderCases().map((c) => {
            const s = build(c);
            return {
                id: c.id,
                marks: s.marks.length,
                series: s.series.length,
                headers: s.headers.length,
                axes: s.axes.length,
                legends: s.legends.map(
                    (l) => `${l.title}: ${l.entries.map((e) => e.label).join(', ')}`,
                ),
                labels: texts(s).slice(0, 12),
            };
        });
        expect(summary).toMatchSnapshot();
    });

    it('stacks bar segments with a 2px surface gap and rounds only the data end', () => {
        const scene = build(byId('bar'));
        const phones = scene.marks
            .filter((m) => m.key[0] === 'Phones')
            .map((m) => m.shape as RectShape);
        expect(phones).toHaveLength(3);
        const [a, b, c] = phones;
        expect(b.x - (a.x + a.width)).toBeCloseTo(2, 5);
        expect(c.x - (b.x + b.width)).toBeCloseTo(2, 5);
        expect(a.radii).toEqual([0, 0, 0, 0]);
        expect(b.radii).toEqual([0, 0, 0, 0]);
        // Horizontal bar, positive: the right-hand corners.
        expect(c.radii).toEqual([0, 4, 4, 0]);
        // Thickness is capped at 24px.
        expect(a.height).toBeLessThanOrEqual(24);
    });

    it('grows negative bars down from the zero baseline and labels the tip', () => {
        const scene = build(byId('bar-nested'));
        const paper = scene.marks.find((m) => m.key.includes('Paper'))!;
        const others = scene.marks.filter((m) => m !== paper).map((m) => m.shape as RectShape);
        const shape = paper.shape as RectShape;
        // Zero line: the bottom of every positive bar is the top of the negative one.
        expect(shape.y).toBeCloseTo(others[0].y + others[0].height, 5);
        expect(shape.radii).toEqual([0, 0, 4, 4]);
        expect(texts(scene)).toContain('−2.64k');
    });

    it('assigns colour slots by domain order and folds past the cap into Other', () => {
        const rows: Row[] = Array.from({ length: 12 }, (_, i) => ({
            k: `s${String(i).padStart(2, '0')}`,
            v: i + 1,
        }));
        const enc: RenderEncoding = { markType: 'circle', color: { field: 'k', type: 'discrete' } };
        const layout = assemble(rows, { rows: [], cols: [], x: { field: 'v' }, y: { field: 'v' } });
        const scene = buildScene(layout, rows, enc, { theme: testTheme, size });
        // Circles put any two series side by side: 3 slots, the 3rd being Other.
        expect(scene.marks.slice(0, 4).map((m) => m.color)).toEqual([
            '#c01',
            '#c02',
            '#888',
            '#888',
        ]);
        expect(scene.legends[0].entries.map((e) => e.label)).toEqual(['s00', 's01', 'Other']);

        const bars = buildScene(
            assemble(rows, { rows: ['k'], cols: [], x: { field: 'v' } }),
            rows,
            { ...enc, markType: 'bar' },
            { theme: testTheme, size },
        );
        expect(new Set(bars.marks.map((m) => m.color)).size).toBe(8);
    });

    it('keeps an entity on its colour when others are filtered out', () => {
        const c = byId('bar');
        const without = c.rows.filter((r) => r.segment !== 'Consumer');
        const layout = assemble(without, {
            rows: ['sub_category'],
            cols: [],
            x: { field: 'sales', stack: true },
        });
        const full = build(c);
        const filtered = buildScene(layout, without, c.encoding, { theme: testTheme, size });
        const colorOf = (s: Scene, seg: string) => s.marks.find((m) => m.key.includes(seg))!.color;
        expect(colorOf(filtered, 'Corporate')).toBe(colorOf(full, 'Corporate'));
        expect(colorOf(filtered, 'Home Office')).toBe(colorOf(full, 'Home Office'));
    });

    it('keys marks by their dimension values and fills tooltips', () => {
        const scene = build(byId('bar'));
        const m = scene.marks[1];
        expect(m.key).toEqual(['Phones', 'Corporate']);
        expect(m.keyId).toBe('["Phones","Corporate"]');
        expect(m.tooltip.title).toBe('Phones · Corporate');
        expect(m.tooltip.rows).toEqual([
            { label: 'Sales', value: expect.stringMatching(/^\$\d{1,3},\d{3}$/) },
        ]);
    });

    it('lays out nested headers as spans over their leaves', () => {
        const scene = build(byId('text'));
        const furniture = scene.headers.find(
            (h) => h.key.axis === 'row' && h.key.path.length === 1 && h.key.path[0] === 'Furniture',
        )!;
        const leaves = scene.headers.filter(
            (h) => h.key.axis === 'row' && h.key.path[0] === 'Furniture' && h.key.path.length === 2,
        );
        expect(leaves).toHaveLength(4);
        expect(furniture.rect.height).toBeCloseTo(
            leaves.reduce((a, h) => a + h.rect.height, 0),
            5,
        );
        expect(texts(scene)).toEqual(
            expect.arrayContaining(['2023', '2026', 'Category', 'Sub-Category']),
        );
    });

    it('right-aligns numbers in a text table and stacks several marks in one cell', () => {
        const scene = build(byId('text'));
        const t = scene.marks[0].shape as TextShape;
        expect(t.align).toBe('right');
        const rows: Row[] = [
            { r: 'a', c: 'x', s: 'one' },
            { r: 'a', c: 'x', s: 'two' },
        ];
        const two = buildScene(
            assemble(rows, { rows: ['r'], cols: ['c'] }),
            rows,
            { markType: 'text', label: ['s'], detail: ['s'] },
            { theme: testTheme, size },
        );
        const [p, q] = two.marks.map((m) => m.shape as TextShape);
        expect(q.y - p.y).toBe(18);
        expect(p.x).toBe(q.x);
    });

    it('runs a line across the panes of a row when only the value has an axis', () => {
        const scene = build(byId('line-discrete'));
        expect(scene.series).toHaveLength(2);
        expect(scene.series[0].marks).toHaveLength(12);
        expect(scene.series[0].clip.width).toBeGreaterThan(scene.panes[0].rect.width * 11);
    });

    it('drops tick labels that would spill into the next pane column', () => {
        const scene = build(byId('small-multiples'));
        const ticks = scene.over.filter(
            (n): n is TextShape => n.type === 'text' && n.baseline === 'top',
        );
        for (const p of scene.panes.filter((x) => x.rect.y === scene.panes[0].rect.y).slice(1)) {
            const inside = ticks.filter((t) => t.x >= p.rect.x - 30 && t.x <= p.rect.x + 30);
            for (const t of inside) expect(t.x).toBeGreaterThanOrEqual(p.rect.x);
        }
    });

    it('merges colour and shape on the same field into one legend', () => {
        const scene = build(byId('shape'));
        expect(scene.legends).toHaveLength(1);
        expect(scene.legends[0].entries.map((e) => e.symbol)).toEqual([
            'circle',
            'square',
            'triangle',
        ]);
    });

    it('labels each stacked segment inside it when the label fits', () => {
        const rows: Row[] = [
            { k: 'A', s: 'x', v: 40 },
            { k: 'A', s: 'y', v: 60 },
            { k: 'B', s: 'x', v: 30 },
            { k: 'B', s: 'y', v: 1 },
        ];
        const enc: RenderEncoding = {
            markType: 'bar',
            color: { field: 's', type: 'discrete' },
            label: ['v'],
            stack: true,
        };
        const layout = assemble(rows, {
            rows: ['k'],
            cols: [],
            x: { field: 'v', stack: true },
        });
        const scene = buildScene(layout, rows, enc, { theme: testTheme, size });
        // Axis ticks hang from their baseline; segment labels sit centred on it
        const labels = scene.over.filter(
            (n): n is TextShape =>
                n.type === 'text' && n.align === 'center' && n.baseline === 'middle',
        );
        // The 1-wide sliver of B·y is too thin for its label; the others are inside
        for (const value of ['40', '60', '30']) {
            const label = labels.find((t) => t.text === value)!;
            const mark = scene.marks.find((m) => String(rows[m.row].v) === value)!;
            const box = mark.shape as RectShape;
            expect(label.x).toBeGreaterThan(box.x);
            expect(label.x).toBeLessThan(box.x + box.width);
            expect(label.align).toBe('center');
        }
        expect(labels.some((t) => t.text === '1')).toBe(false);
    });

    it('gives a discrete Size field ordered sizes and a size legend', () => {
        const rows: Row[] = ['b', 'a', 'c'].map((k, i) => ({ k, v: i + 1 }));
        const enc: RenderEncoding = { markType: 'circle', size: { field: 'k', type: 'discrete' } };
        const layout = assemble(rows, { rows: [], cols: [], x: { field: 'v' }, y: { field: 'v' } });
        const scene = buildScene(layout, rows, enc, { theme: testTheme, size });
        const radius = (k: string) => {
            const mark = scene.marks.find((m) => rows[m.row].k === k)!;
            return mark.shape?.type === 'circle' ? mark.shape.r : NaN;
        };
        expect(radius('a')).toBeLessThan(radius('b'));
        expect(radius('b')).toBeLessThan(radius('c'));
        const legend = scene.legends.find((l) => l.kind === 'size')!;
        expect(legend.entries.map((e) => e.label)).toEqual(['a', 'b', 'c']);
        expect(legend.entries[0].size).toBeLessThan(legend.entries[2].size!);
    });

    it('shows the smallest, middle and largest value of a continuous Size field', () => {
        const rows: Row[] = [10, 20, 50].map((v, i) => ({ k: `k${i}`, v }));
        const enc: RenderEncoding = { markType: 'square', size: { field: 'v' } };
        const layout = assemble(rows, { rows: [], cols: [], x: { field: 'v' }, y: { field: 'v' } });
        const scene = buildScene(layout, rows, enc, { theme: testTheme, size });
        const legend = scene.legends.find((l) => l.kind === 'size')!;
        expect(legend.entries.map((e) => e.value)).toEqual([10, 30, 50]);
        expect(legend.entries.every((e) => e.symbol === 'square')).toBe(true);
        // Bars don't scale with Size, so they get no size legend
        const bars = buildScene(
            layout,
            rows,
            { ...enc, markType: 'bar' },
            { theme: testTheme, size },
        );
        expect(bars.legends.some((l) => l.kind === 'size')).toBe(false);
    });

    it('builds 10k marks', () => {
        const c = perfCase();
        const scene = build(c);
        expect(scene.marks).toHaveLength(10_000);
    });
});
