// Canvas 2D backend. Marks are batched by style, so 10k marks cost a few dozen fill calls
// rather than 10k of them.

import { cssFont } from './format.ts';
import { symbolPath } from './symbols.ts';
import type {
    CircleShape,
    InteractionState,
    MarkKey,
    RectShape,
    Scene,
    SceneMark,
    SceneNode,
    Shape,
    SymbolShape,
    TextShape,
} from './types.ts';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DrawOptions {
    /** Per-mark opacity, indexed by mark id. Defaults to full opacity. */
    alpha?: Float32Array;
    /** Marks to outline as hovered. */
    hover?: readonly number[];
}

/** Opacity per mark for a selection/highlight state: everything not picked is dimmed. */
export function targetAlpha(scene: Scene, state: InteractionState | undefined): Float32Array {
    const out = new Float32Array(scene.marks.length).fill(1);
    const picked = new Set<string>();
    for (const k of state?.selection ?? []) picked.add(JSON.stringify(k));
    for (const k of state?.highlight ?? []) picked.add(JSON.stringify(k));
    if (picked.size === 0) return out;
    for (const m of scene.marks) if (!picked.has(m.keyId)) out[m.id] = scene.style.dimOpacity;
    return out;
}

export function marksForKey(scene: Scene, key: MarkKey | null | undefined): number[] {
    if (!key) return [];
    const id = JSON.stringify(key);
    return scene.marks.filter((m) => m.keyId === id).map((m) => m.id);
}

/**
 * Draws a scene into a 2D context whose transform already maps scene px to the canvas
 * (scale it by devicePixelRatio first). Static use: pass an interaction state.
 */
export function drawCanvas(ctx: Ctx2D, scene: Scene, state?: InteractionState): void {
    drawScene(ctx, scene, {
        alpha: targetAlpha(scene, state),
        hover: marksForKey(scene, state?.hover),
    });
}

export function drawScene(ctx: Ctx2D, scene: Scene, opts: DrawOptions = {}): void {
    const fonts = scene.style.fonts;
    ctx.save();
    ctx.fillStyle = scene.background;
    ctx.fillRect(0, 0, scene.width, scene.height);
    for (const n of scene.under) drawNode(ctx, n, fonts);

    // The marks come from a bitmap of every mark at full opacity, cached per scene. Dimming
    // blits it at the lowest opacity in play, then redraws only the marks above that level,
    // at the opacity that composites to their own: cost follows the selection, not the
    // chart. With no selection the marks cost one blit.
    const alpha = opts.alpha;
    let floor = 1;
    if (alpha) for (let i = 0; i < alpha.length; i++) if (alpha[i] < floor) floor = alpha[i];
    const dpr = ctx.getTransform().a || 1;
    const layer = marksLayer(scene, dpr);
    if (layer) {
        ctx.globalAlpha = floor;
        ctx.drawImage(layer, 0, 0, scene.width, scene.height);
        ctx.globalAlpha = 1;
        if (floor < 1) drawMarks(ctx, scene, alpha, floor);
    } else drawMarks(ctx, scene, alpha);

    for (const n of scene.over) drawNode(ctx, n, fonts);
    ctx.restore();
    if (opts.hover?.length) drawHover(ctx, scene, opts.hover);
}

const layers = new WeakMap<Scene, { dpr: number; img: HTMLCanvasElement | OffscreenCanvas }>();

function marksLayer(scene: Scene, dpr: number): HTMLCanvasElement | OffscreenCanvas | null {
    if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') return null;
    const hit = layers.get(scene);
    if (hit && hit.dpr === dpr) return hit.img;
    const w = Math.max(1, Math.round(scene.width * dpr));
    const h = Math.max(1, Math.round(scene.height * dpr));
    const img = makeCanvas(w, h);
    const c = img.getContext('2d') as Ctx2D | null;
    if (!c) return null;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMarks(c, scene);
    layers.set(scene, { dpr, img });
    return img;
}

/** The hover layer alone: a 1.5px ink outline, or a ringed dot on a line point. */
export function drawHover(ctx: Ctx2D, scene: Scene, ids: readonly number[]): void {
    ctx.save();
    for (const id of ids) {
        const m = scene.marks[id];
        if (!m) continue;
        const pane = scene.panes[m.pane];
        ctx.save();
        if (pane && m.series === undefined && m.shape?.type !== 'text') {
            ctx.beginPath();
            ctx.rect(pane.rect.x - 2, pane.rect.y - 2, pane.rect.width + 4, pane.rect.height + 4);
            ctx.clip();
        }
        outline(ctx, scene, m);
        ctx.restore();
    }
    ctx.restore();
}

function outline(ctx: Ctx2D, scene: Scene, m: SceneMark) {
    const ink = scene.style.hover;
    const s = m.shape;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = ink;
    if (m.series !== undefined || !s) {
        const cx = m.bounds.x + m.bounds.width / 2;
        const cy = m.bounds.y + m.bounds.height / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = scene.style.surface;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = ink;
        ctx.stroke();
        return;
    }
    ctx.beginPath();
    if (s.type === 'rect')
        roundRect(ctx, s.x - 0.75, s.y - 0.75, s.width + 1.5, s.height + 1.5, s.radii);
    else if (s.type === 'circle') ctx.arc(s.cx, s.cy, s.r + 0.75, 0, Math.PI * 2);
    else if (s.type === 'symbol') {
        ctx.translate(s.cx, s.cy);
        ctx.stroke(path2d(symbolPath(s.symbol, s.size * 1.35)));
        return;
    } else {
        const b = m.bounds;
        roundRect(ctx, b.x, b.y, b.width, b.height, [3, 3, 3, 3]);
    }
    ctx.stroke();
}

// ─── Marks ───────────────────────────────────────────────────────────────────────────

interface Bucket {
    alpha: number;
    style: string;
    shapes: Shape[];
}

/**
 * Draws marks at their opacity. With `floor`, only marks above it, at the opacity that,
 * over the same mark already drawn at `floor`, composites to their own.
 */
function drawMarks(ctx: Ctx2D, scene: Scene, alpha?: Float32Array, floor?: number) {
    const raw = (id: number) => (alpha ? alpha[id] : 1);
    const lift = (v: number) => (floor === undefined ? v : (v - floor) / (1 - floor));
    const skip = (v: number) => floor !== undefined && v <= floor + 0.001;
    const fonts = scene.style.fonts;

    // Lines and areas: one path per series, dimmed only when none of its points is picked.
    for (const s of scene.series) {
        let sa = s.marks.length ? 0 : 1;
        for (const id of s.marks) sa = Math.max(sa, raw(id));
        if (skip(sa)) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(s.clip.x, s.clip.y, s.clip.width, s.clip.height);
        ctx.clip();
        ctx.globalAlpha = lift(sa);
        for (const shape of s.shapes) drawNode(ctx, shape, fonts);
        ctx.restore();
    }

    for (const [pane, list] of groupsOf(scene)) {
        ctx.save();
        if (pane >= 0) {
            const r = scene.panes[pane].rect;
            ctx.beginPath();
            ctx.rect(r.x, r.y, r.width, r.height);
            ctx.clip();
        }
        // Buckets by opacity, then by style (styles are precomputed per scene).
        const byAlpha = new Map<number, Map<string, Bucket>>();
        for (const { m, style } of list) {
            const v = raw(m.id);
            if (skip(v)) continue;
            const al = Math.round(lift(v) * 100) / 100;
            let styles = byAlpha.get(al);
            if (!styles) byAlpha.set(al, (styles = new Map()));
            let b = styles.get(style);
            if (!b) styles.set(style, (b = { alpha: al, style, shapes: [] }));
            b.shapes.push(m.shape!);
        }
        // Dimmed marks first, so picked ones sit on top.
        for (const al of [...byAlpha.keys()].sort((x, y) => x - y))
            for (const b of byAlpha.get(al)!.values()) drawBucket(ctx, b, fonts);
        ctx.restore();
    }
}

/** Marks with shapes, grouped by clip (each clipped pane alone, the rest as -1). */
const grouped = new WeakMap<Scene, Map<number, { m: SceneMark; style: string }[]>>();
function groupsOf(scene: Scene) {
    let groups = grouped.get(scene);
    if (groups) return groups;
    groups = new Map();
    for (const m of scene.marks) {
        if (!m.shape) continue;
        const g = scene.panes[m.pane]?.clip ? m.pane : -1;
        let list = groups.get(g);
        if (!list) groups.set(g, (list = []));
        list.push({ m, style: styleKey(m.shape) });
    }
    grouped.set(scene, groups);
    return groups;
}

function styleKey(s: Shape): string {
    switch (s.type) {
        case 'text':
            return `t|${s.fill}|${s.font.size}|${s.font.weight}|${s.font.family}|${s.align}|${s.baseline}`;
        case 'symbol':
            return `y|${s.symbol}|${s.fill ?? ''}|${s.stroke ?? ''}|${s.strokeWidth ?? 0}|${s.opacity ?? 1}`;
        case 'line':
            return `l|${s.stroke}|${s.strokeWidth}`;
        default:
            return `${s.type[0]}|${s.fill ?? ''}|${s.stroke ?? ''}|${s.strokeWidth ?? 0}|${s.opacity ?? 1}`;
    }
}

function drawBucket(ctx: Ctx2D, b: Bucket, fonts: Scene['style']['fonts']) {
    const first = b.shapes[0];
    ctx.globalAlpha = b.alpha * ('opacity' in first ? (first.opacity ?? 1) : 1);
    if (first.type === 'text') {
        ctx.fillStyle = first.fill;
        ctx.font = cssFont(first.font, fonts.sans, fonts.mono);
        ctx.textAlign = first.align;
        ctx.textBaseline = first.baseline;
        for (const s of b.shapes as TextShape[]) ctx.fillText(s.text, s.x, s.y);
        return;
    }
    if (first.type === 'line' || first.type === 'path') {
        for (const s of b.shapes) drawNode(ctx, s, fonts);
        return;
    }
    if ((first.type === 'circle' || first.type === 'symbol') && b.shapes.length > SPRITE_MIN) {
        stampSprites(ctx, b.shapes as (CircleShape | SymbolShape)[]);
        return;
    }
    if (first.type === 'symbol') {
        const p = new Path2D();
        const m = new DOMMatrix();
        for (const s of b.shapes) {
            if (s.type !== 'symbol') continue;
            m.e = s.cx;
            m.f = s.cy;
            p.addPath(path2d(symbolPath(s.symbol, s.size)), m);
        }
        if (first.fill) {
            ctx.fillStyle = first.fill;
            ctx.fill(p);
        }
        if (first.stroke) {
            ctx.strokeStyle = first.stroke;
            ctx.lineWidth = first.strokeWidth ?? 1;
            ctx.lineCap = 'round';
            ctx.stroke(p);
        }
        return;
    }
    ctx.beginPath();
    for (const s of b.shapes) {
        if (s.type === 'rect') roundRect(ctx, s.x, s.y, s.width, s.height, s.radii);
        else if (s.type === 'circle') {
            ctx.moveTo(s.cx + s.r, s.cy);
            ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
        }
    }
    if ('fill' in first && first.fill) {
        ctx.fillStyle = first.fill;
        ctx.fill();
    }
    if ('stroke' in first && first.stroke) {
        ctx.strokeStyle = first.stroke;
        ctx.lineWidth = first.strokeWidth ?? 1;
        ctx.stroke();
    }
}

// ─── Nodes ───────────────────────────────────────────────────────────────────────────

function drawNode(ctx: Ctx2D, n: SceneNode, fonts: Scene['style']['fonts']) {
    switch (n.type) {
        case 'group':
            ctx.save();
            if (n.clip) {
                ctx.beginPath();
                ctx.rect(n.clip.x, n.clip.y, n.clip.width, n.clip.height);
                ctx.clip();
            }
            for (const c of n.children) drawNode(ctx, c, fonts);
            ctx.restore();
            return;
        case 'line':
            ctx.beginPath();
            ctx.moveTo(n.x1, n.y1);
            ctx.lineTo(n.x2, n.y2);
            ctx.strokeStyle = n.stroke;
            ctx.lineWidth = n.strokeWidth;
            ctx.stroke();
            return;
        case 'text':
            ctx.save();
            ctx.fillStyle = n.fill;
            ctx.font = cssFont(n.font, fonts.sans, fonts.mono);
            ctx.textAlign = n.align;
            ctx.textBaseline = n.baseline;
            if (n.rotate) {
                ctx.translate(n.x, n.y);
                ctx.rotate((n.rotate * Math.PI) / 180);
                ctx.fillText(n.text, 0, 0);
            } else ctx.fillText(n.text, n.x, n.y);
            ctx.restore();
            return;
        default:
            paint(ctx, n);
    }
}

function paint(ctx: Ctx2D, s: Exclude<Shape, TextShape>) {
    ctx.save();
    if ('opacity' in s && s.opacity !== undefined) ctx.globalAlpha *= s.opacity;
    let p: Path2D | null = null;
    ctx.beginPath();
    if (s.type === 'rect') roundRect(ctx, s.x, s.y, s.width, s.height, s.radii);
    else if (s.type === 'circle') ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
    else if (s.type === 'path') p = path2d(s.d);
    else if (s.type === 'symbol') {
        ctx.translate(s.cx, s.cy);
        p = path2d(symbolPath(s.symbol, s.size));
    } else if (s.type === 'line') {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
    }
    if ('fill' in s && s.fill) {
        ctx.fillStyle = s.fill;
        if (p) ctx.fill(p);
        else ctx.fill();
    }
    if (s.stroke) {
        ctx.strokeStyle = s.stroke;
        ctx.lineWidth = s.strokeWidth ?? 1;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (p) ctx.stroke(p);
        else ctx.stroke();
    }
    ctx.restore();
}

function roundRect(
    ctx: Ctx2D,
    x: number,
    y: number,
    w: number,
    h: number,
    radii: RectShape['radii'],
) {
    if (!radii || (radii[0] === 0 && radii[1] === 0 && radii[2] === 0 && radii[3] === 0))
        ctx.rect(x, y, w, h);
    else ctx.roundRect(x, y, w, h, radii);
}

const paths = new Map<string, Path2D>();
function path2d(d: string): Path2D {
    let p = paths.get(d);
    if (!p) {
        if (paths.size > 512) paths.clear();
        p = new Path2D(d);
        paths.set(d, p);
    }
    return p;
}

// ─── Sprites ─────────────────────────────────────────────────────────────────────────
//
// Dots and glyphs come in a handful of styles but thousands of copies. Each style is
// painted once into a small canvas and stamped with drawImage, which is far cheaper than
// filling and stroking thousands of arcs (10k ringed dots: ~20 ms as paths, a few ms as
// stamps).

const SPRITE_MIN = 64;
const sprites = new Map<string, { img: HTMLCanvasElement | OffscreenCanvas; half: number }>();

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
}

function sprite(s: CircleShape | SymbolShape, dpr: number) {
    const reach = s.type === 'circle' ? s.r : Math.sqrt(s.size) * 0.8;
    const half = reach + (s.strokeWidth ?? 0) / 2 + 1;
    const key = `${styleKey(s)}|${reach.toFixed(2)}|${dpr}`;
    let sp = sprites.get(key);
    if (!sp) {
        if (sprites.size > 256) sprites.clear();
        const px = Math.ceil(half * 2 * dpr);
        const img = makeCanvas(px, px);
        const c = img.getContext('2d') as Ctx2D;
        c.scale(dpr, dpr);
        c.translate(px / dpr / 2, px / dpr / 2);
        paint(
            c,
            s.type === 'circle'
                ? { ...s, cx: 0, cy: 0, opacity: undefined }
                : { ...s, cx: 0, cy: 0, opacity: undefined },
        );
        sp = { img, half: px / dpr / 2 };
        sprites.set(key, sp);
    }
    return sp;
}

function stampSprites(ctx: Ctx2D, shapes: (CircleShape | SymbolShape)[]) {
    const dpr = ctx.getTransform().a || 1;
    let last: CircleShape | SymbolShape | null = null;
    let sp: ReturnType<typeof sprite> | null = null;
    for (const s of shapes) {
        // Shapes in a bucket share a style; only the size can differ (Size encoding).
        if (
            !last ||
            (s.type === 'circle'
                ? s.r !== (last as CircleShape).r
                : s.size !== (last as SymbolShape).size)
        ) {
            sp = sprite(s, dpr);
            last = s;
        }
        const cx = s.cx;
        const cy = s.cy;
        // Snap to device pixels so stamps stay as sharp as the paths they replace.
        const x = Math.round((cx - sp!.half) * dpr) / dpr;
        const y = Math.round((cy - sp!.half) * dpr) / dpr;
        ctx.drawImage(sp!.img, x, y, sp!.half * 2, sp!.half * 2);
    }
}
