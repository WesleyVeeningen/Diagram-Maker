// Hit testing on a d3-quadtree of mark centres, built once per scene (architecture.md §8).
// Hover never touches the query or the layout.

import { quadtree, type Quadtree, type QuadtreeLeaf } from 'd3-quadtree';
import type { AxisId, HeaderKey, Rect, Scene, SceneMark } from './types.ts';

export interface Hit {
    mark?: SceneMark;
    header?: HeaderKey;
    axis?: AxisId;
}

export interface HitIndex {
    hitTest(x: number, y: number): Hit | null;
    hitRect(r: Rect): SceneMark[];
}

/** Points (dots, glyphs, line vertices) are small, so they catch the pointer from nearby. */
const POINT_REACH = 10;
const AREA_REACH = 1;

interface Item {
    x: number;
    y: number;
    m: SceneMark;
}

export function buildHitIndex(scene: Scene): HitIndex {
    const items: Item[] = scene.marks.map((m) => ({
        x: m.bounds.x + m.bounds.width / 2,
        y: m.bounds.y + m.bounds.height / 2,
        m,
    }));
    let halfW = 0;
    let halfH = 0;
    for (const { m } of items) {
        halfW = Math.max(halfW, m.bounds.width / 2);
        halfH = Math.max(halfH, m.bounds.height / 2);
    }
    const tree: Quadtree<Item> = quadtree<Item>()
        .x((d) => d.x)
        .y((d) => d.y)
        .addAll(items);
    const isPoint = (m: SceneMark) =>
        m.series !== undefined ||
        m.shape?.type === 'circle' ||
        m.shape?.type === 'symbol' ||
        (m.shape?.type === 'rect' && m.bounds.width <= 16 && m.bounds.height <= 16);

    /** Every item whose bounds, grown by `pad`, overlap the rectangle. */
    const visit = (x0: number, y0: number, x1: number, y1: number, pad: number, out: Item[]) => {
        const ex = halfW + pad;
        const ey = halfH + pad;
        tree.visit((node, nx0, ny0, nx1, ny1) => {
            if (!node.length) {
                let leaf: QuadtreeLeaf<Item> | undefined = node as QuadtreeLeaf<Item>;
                do {
                    const b = leaf.data.m.bounds;
                    if (
                        b.x - pad <= x1 &&
                        b.x + b.width + pad >= x0 &&
                        b.y - pad <= y1 &&
                        b.y + b.height + pad >= y0
                    )
                        out.push(leaf.data);
                } while ((leaf = leaf.next));
            }
            return nx0 > x1 + ex || nx1 < x0 - ex || ny0 > y1 + ey || ny1 < y0 - ey;
        });
    };

    return {
        hitTest(x, y) {
            const near: Item[] = [];
            visit(x, y, x, y, POINT_REACH, near);
            let best: SceneMark | undefined;
            let bestScore = Infinity;
            for (const { m, x: cx, y: cy } of near) {
                const b = m.bounds;
                const inside = x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
                let score: number;
                if (isPoint(m)) {
                    const dist = Math.hypot(x - cx, y - cy);
                    if (!inside && dist > POINT_REACH + Math.max(b.width, b.height) / 2) continue;
                    score = dist;
                } else {
                    const dx = Math.max(b.x - x, 0, x - b.x - b.width);
                    const dy = Math.max(b.y - y, 0, y - b.y - b.height);
                    if (dx > AREA_REACH || dy > AREA_REACH) continue;
                    // Inside an area mark wins over a near miss; smaller marks win ties.
                    score = inside
                        ? -1 / (1 + b.width * b.height)
                        : POINT_REACH + Math.hypot(dx, dy);
                }
                if (score < bestScore) {
                    bestScore = score;
                    best = m;
                }
            }
            if (best) return { mark: best };
            for (const h of scene.headers) if (contains(h.rect, x, y)) return { header: h.key };
            for (const a of scene.axes) if (contains(a.rect, x, y)) return { axis: a.id };
            return null;
        },
        hitRect(r) {
            const out: Item[] = [];
            visit(r.x, r.y, r.x + r.width, r.y + r.height, 0, out);
            return out.map((d) => d.m).sort((a, b) => a.id - b.id);
        },
    };
}

function contains(r: Rect, x: number, y: number) {
    return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}
