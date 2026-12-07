import { examples } from '../../spec/index.ts';
import { canvasSize, describeSize, presetOf } from './size.ts';
import { minNodeSize, rectOf, solveLayout, splitLength, zoneOf } from './solve.ts';
import { box, dashboard, tile } from './testing.ts';

const viewport = { width: 1000, height: 600 };

describe('splitLength', () => {
    it('shares the space by weight', () => {
        expect(
            splitLength(900, [
                { min: 0, weight: 1 },
                { min: 0, weight: 2 },
            ]),
        ).toEqual([300, 600]);
    });

    it('gives fixed tiles their pixels and the rest to fill tiles', () => {
        expect(
            splitLength(1000, [
                { min: 0, weight: 1, fixed: 240 },
                { min: 0, weight: 1 },
                { min: 0, weight: 1 },
            ]),
        ).toEqual([240, 380, 380]);
    });

    it('freezes a fill tile at its minimum and shares the rest again', () => {
        expect(
            splitLength(400, [
                { min: 200, weight: 1 },
                { min: 0, weight: 3 },
            ]),
        ).toEqual([200, 200]);
    });

    it('squeezes fixed tiles toward their minimum when fill tiles need room', () => {
        // 300 for the fixed tile would leave the fill tile under its 150 minimum
        const [fixed, fill] = splitLength(400, [
            { min: 100, weight: 1, fixed: 300 },
            { min: 150, weight: 1 },
        ]);
        expect(fixed + fill).toBe(400);
        expect(fill).toBe(150);
        expect(fixed).toBe(250);
    });

    it('distributes evenly, ignoring weights and fixed sizes', () => {
        expect(
            splitLength(
                600,
                [
                    { min: 0, weight: 5, fixed: 50 },
                    { min: 0, weight: 1 },
                    { min: 0, weight: 1 },
                ],
                true,
            ),
        ).toEqual([200, 200, 200]);
    });

    it('overflows at the minimums when even those do not fit', () => {
        expect(
            splitLength(100, [
                { min: 80, weight: 1 },
                { min: 80, weight: 1 },
            ]),
        ).toEqual([80, 80]);
    });
});

describe('canvasSize', () => {
    const min = { width: 0, height: 0 };

    it('keeps a fixed size whatever the viewport', () => {
        expect(canvasSize({ mode: 'fixed', width: 1280, height: 800 }, viewport, min)).toEqual({
            width: 1280,
            height: 800,
        });
    });

    it('fills the viewport when automatic, but never below the minimum', () => {
        expect(canvasSize({ mode: 'automatic' }, viewport, min)).toEqual(viewport);
        expect(canvasSize({ mode: 'automatic' }, viewport, { width: 1200, height: 0 })).toEqual({
            width: 1200,
            height: 600,
        });
    });

    it('clamps to the range', () => {
        const range = {
            mode: 'range' as const,
            minWidth: 800,
            maxWidth: 900,
            minHeight: 700,
            maxHeight: 900,
        };
        expect(canvasSize(range, viewport, min)).toEqual({ width: 900, height: 700 });
    });

    it('names presets', () => {
        expect(presetOf({ mode: 'fixed', width: 1280, height: 800 })?.name).toBe('Desktop');
        expect(describeSize({ mode: 'fixed', width: 1280, height: 800 })).toBe(
            'Desktop (1280 × 800)',
        );
        expect(describeSize({ mode: 'automatic' })).toBe('Automatic');
    });
});

describe('solveLayout', () => {
    it('splits a horizontal container left to right', () => {
        const layout = solveLayout(
            dashboard(box('n1', 'horizontal', [tile('a'), tile('b')])),
            viewport,
        );
        expect(layout.canvas).toEqual(viewport);
        expect(zoneOf(layout, 'a')?.rect).toEqual({ x: 0, y: 0, width: 500, height: 600 });
        expect(zoneOf(layout, 'b')?.rect).toEqual({ x: 500, y: 0, width: 500, height: 600 });
    });

    it('nests containers and rounds edges so tiles meet without gaps', () => {
        const root = box('n1', 'vertical', [
            tile('a'),
            box('n2', 'horizontal', [tile('b'), tile('c'), tile('d')]),
        ]);
        const layout = solveLayout(dashboard(root), viewport);
        const [b, c, d] = ['b', 'c', 'd'].map((id) => zoneOf(layout, id)!.rect);
        expect(b.y).toBe(300);
        expect(b.x + b.width).toBe(c.x);
        expect(c.x + c.width).toBe(d.x);
        expect(d.x + d.width).toBe(1000);
        expect([b.width, c.width, d.width].sort()).toEqual([333, 333, 334]);
        expect(zoneOf(layout, 'b')?.depth).toBe(2);
        expect(zoneOf(layout, 'b')?.parentId).toBe('n2');
    });

    it('gives fixed tiles their pixels', () => {
        const root = box('n1', 'horizontal', [
            tile('a'),
            tile('legend', { mode: 'fixed', px: 200 }),
        ]);
        const layout = solveLayout(dashboard(root), viewport);
        expect(zoneOf(layout, 'legend')?.rect).toEqual({ x: 800, y: 0, width: 200, height: 600 });
        expect(layout.containers[0].children).toEqual([
            { nodeId: 'a', length: 800 },
            { nodeId: 'legend', length: 200 },
        ]);
    });

    it('grows an automatic canvas to fit the minimum sizes', () => {
        // Ten sheets side by side need 10 × 120 px
        const root = box(
            'n1',
            'horizontal',
            Array.from({ length: 10 }, (_, i) => tile(`s${i}`)),
        );
        expect(minNodeSize(root)).toEqual({ width: 1200, height: 90 });
        const layout = solveLayout(dashboard(root), viewport);
        expect(layout.canvas).toEqual({ width: 1200, height: 600 });
        expect(zoneOf(layout, 's9')?.rect.x).toBe(1080);
    });

    it('stacks floating tiles on top in list order', () => {
        const d = dashboard(box('n1', 'vertical', [tile('a')]), {
            floating: [
                { node: tile('f1'), x: 10, y: 20, width: 300, height: 200 },
                { node: tile('hidden'), x: 0, y: 0, width: 10, height: 10, hidden: true },
                { node: tile('f2'), x: 50, y: 60, width: 100, height: 100 },
            ],
        });
        const layout = solveLayout(d, viewport);
        expect(layout.zones.map((z) => [z.nodeId, z.z, z.floating])).toEqual([
            ['a', 0, false],
            ['f1', 1, true],
            ['f2', 3, true],
        ]);
        expect(zoneOf(layout, 'f1')?.rect).toEqual({ x: 10, y: 20, width: 300, height: 200 });
    });

    it('lays out a floating container inside its rectangle', () => {
        const d = dashboard(box('n1', 'vertical', []), {
            floating: [
                {
                    node: box('n2', 'vertical', [tile('a'), tile('b')]),
                    x: 100,
                    y: 100,
                    width: 200,
                    height: 400,
                },
            ],
        });
        const layout = solveLayout(d, viewport);
        expect(zoneOf(layout, 'b')?.rect).toEqual({ x: 100, y: 300, width: 200, height: 200 });
        expect(rectOf(layout, 'n2')).toEqual({ x: 100, y: 100, width: 200, height: 400 });
    });

    it('solves the example dashboard at its fixed size', () => {
        const wb = examples.find((e) => e.id === 'dashboard')!.workbook;
        const layout = solveLayout(wb.dashboards[0], viewport);
        expect(layout.canvas).toEqual({ width: 1200, height: 800 });
        // The title takes a 48 px band across the top, the right column is fixed at 240 px,
        // and the two stacked sheets share the rest evenly
        expect(zoneOf(layout, 'n10')).toMatchObject({
            floating: false,
            rect: { x: 0, y: 0, width: 1200, height: 48 },
        });
        expect(rectOf(layout, 'n5')).toEqual({ x: 960, y: 48, width: 240, height: 752 });
        expect(zoneOf(layout, 'n3')?.rect).toEqual({ x: 0, y: 48, width: 960, height: 376 });
        expect(zoneOf(layout, 'n4')?.rect).toEqual({ x: 0, y: 424, width: 960, height: 376 });
    });

    it('covers no tile of the example dashboard with another', () => {
        // A floating title over the first sheet hid its own title (Sales by region)
        for (const example of examples.filter((e) => e.workbook.dashboards.length > 0)) {
            for (const d of example.workbook.dashboards) {
                const { zones } = solveLayout(d, viewport);
                for (const a of zones)
                    for (const b of zones) {
                        if (a === b) continue;
                        const overlapX = Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width);
                        const overlapY = Math.min(
                            a.rect.y + a.rect.height,
                            b.rect.y + b.rect.height,
                        );
                        const overlaps =
                            overlapX > Math.max(a.rect.x, b.rect.x) &&
                            overlapY > Math.max(a.rect.y, b.rect.y);
                        expect(overlaps, `${a.nodeId} overlaps ${b.nodeId}`).toBe(false);
                    }
            }
        }
    });
});
