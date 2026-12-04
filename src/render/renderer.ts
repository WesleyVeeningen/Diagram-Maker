// The Canvas renderer behind a sheet: draws a scene, keeps hover cheap, and fades
// selection/highlight dimming. Hover and selection never rebuild the scene
// (architecture.md §5: "Hover and selection rerun only the draw").
//
// Two layers: the marks are drawn into an offscreen base canvas, and every visible frame
// is that bitmap plus the hover outline. Moving the pointer costs one drawImage, not
// 10k marks.

import { drawHover, drawScene, marksForKey, targetAlpha } from './canvas.ts';
import { buildHitIndex, type Hit, type HitIndex } from './hit.ts';
import { cubicBezier, parseCubicBezier } from './ease.ts';
import type { InteractionState, MarkKey, Rect, Scene } from './types.ts';

export interface Renderer {
    draw(scene: Scene): void;
    /** Hover redraws the overlay only; selection and highlight fade the dimming. */
    setState(state: InteractionState, opts?: { instant?: boolean }): void;
    hitTest(x: number, y: number): Hit | null;
    hitRect(r: Rect): MarkKey[];
    readonly scene: Scene | null;
    destroy(): void;
}

export interface RendererOptions {
    /** Defaults to window.devicePixelRatio. */
    dpr?: number;
    /** Dimming transition, from the theme's motion tokens. Without one, dimming is instant. */
    transition?: { duration: number; easing: string };
}

export function createCanvasRenderer(
    canvas: HTMLCanvasElement,
    options: RendererOptions = {},
): Renderer {
    const ctx = canvas.getContext('2d')!;
    const base = document.createElement('canvas');
    const bctx = base.getContext('2d')!;
    const duration = options.transition?.duration ?? 0;
    const ease = cubicBezier(...parseCubicBezier(options.transition?.easing ?? 'linear'));
    const reduced = () =>
        typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    let scene: Scene | null = null;
    let index: HitIndex | null = null;
    let dpr = 1;
    let state: InteractionState = {};
    let hoverIds: number[] = [];
    // Current per-mark opacity, and the transition from `from` to `to`.
    let alpha: Float32Array = new Float32Array(0);
    let from = alpha;
    let to = alpha;
    let start = 0;
    let frame = 0;

    const size = (c: HTMLCanvasElement, w: number, h: number) => {
        const pw = Math.round(w * dpr);
        const ph = Math.round(h * dpr);
        if (c.width !== pw) c.width = pw;
        if (c.height !== ph) c.height = ph;
    };

    const paintBase = () => {
        if (!scene) return;
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScene(bctx, scene, { alpha });
    };

    const present = () => {
        if (!scene) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(base, 0, 0);
        if (hoverIds.length) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            drawHover(ctx, scene, hoverIds);
        }
    };

    const tick = (now: number) => {
        frame = 0;
        const t = duration > 0 ? Math.min(1, (now - start) / duration) : 1;
        const e = ease(t);
        for (let i = 0; i < alpha.length; i++) alpha[i] = from[i] + (to[i] - from[i]) * e;
        paintBase();
        present();
        if (t < 1) frame = requestAnimationFrame(tick);
    };

    return {
        get scene() {
            return scene;
        },
        draw(next) {
            scene = next;
            index = buildHitIndex(next);
            dpr = options.dpr ?? (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
            canvas.style.width = `${next.width}px`;
            canvas.style.height = `${next.height}px`;
            size(canvas, next.width, next.height);
            size(base, next.width, next.height);
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            // A new scene is a new chart: no fade from the old one's marks.
            alpha = targetAlpha(next, state);
            from = to = alpha;
            hoverIds = marksForKey(next, state.hover);
            paintBase();
            present();
        },
        setState(nextState, opts) {
            const prev = state;
            state = { ...state, ...nextState };
            if (!scene) return;
            if (prev.hover !== state.hover) hoverIds = marksForKey(scene, state.hover);
            if (prev.selection === state.selection && prev.highlight === state.highlight) {
                present();
                return;
            }
            const target = targetAlpha(scene, state);
            if (opts?.instant || reduced() || duration <= 0) {
                if (frame) cancelAnimationFrame(frame);
                frame = 0;
                alpha = from = to = target;
                paintBase();
                present();
                return;
            }
            // Retarget from wherever the fade is now, so rapid changes never jump.
            from = alpha.slice();
            to = target;
            alpha = from.slice();
            start = performance.now();
            if (!frame) frame = requestAnimationFrame(tick);
        },
        hitTest(x, y) {
            return index?.hitTest(x, y) ?? null;
        },
        hitRect(r) {
            return index ? index.hitRect(r).map((m) => m.key) : [];
        },
        destroy() {
            if (frame) cancelAnimationFrame(frame);
            scene = null;
            index = null;
        },
    };
}
