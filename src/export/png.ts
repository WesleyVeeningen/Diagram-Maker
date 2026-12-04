// PNG export: the scene drawn by the same Canvas backend as the screen, at `scale` device
// pixels per scene pixel. Browser only (it needs a canvas).
import { drawCanvas, type InteractionState, type Scene } from '../render/index.ts';

export interface PngOptions {
    /** Device pixels per scene pixel. Defaults to 2, sharp on HiDPI screens and in print. */
    scale?: number;
    /** Selection and highlight to keep (dimmed marks stay dimmed). Hover is never exported. */
    state?: InteractionState;
}

// Browsers refuse canvases past these (Chrome and Safari's limits, rounded down)
export const MAX_SIDE = 16_384;
export const MAX_AREA = 16_384 * 16_384;

/**
 * The scale actually used: the one asked for, lowered only when the image would be
 * bigger than a browser can draw.
 */
export function fitScale(scene: Scene, scale: number): number {
    if (!(scale > 0)) throw new Error(`PNG scale must be above 0, got ${scale}`);
    const side = Math.max(scene.width, scene.height, 1);
    const area = Math.max(scene.width * scene.height, 1);
    return Math.min(scale, MAX_SIDE / side, Math.sqrt(MAX_AREA / area));
}

export async function toPNG(scene: Scene, options: PngOptions = {}): Promise<Blob> {
    const scale = fitScale(scene, options.scale ?? 2);
    const width = Math.max(1, Math.round(scene.width * scale));
    const height = Math.max(1, Math.round(scene.height * scale));

    // Wait for web fonts, or text would be drawn in the fallback font
    if (typeof document !== 'undefined' && document.fonts) await document.fonts.ready;

    const canvas = makeCanvas(width, height);
    const ctx = canvas.getContext('2d') as
        CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('PNG export needs a 2D canvas, and this browser gave none');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawCanvas(ctx, scene, options.state ? { ...options.state, hover: null } : undefined);

    if (canvas instanceof HTMLCanvasElement) {
        return new Promise((resolve, reject) =>
            canvas.toBlob(
                (blob) => (blob ? resolve(blob) : reject(new Error('The PNG could not be made'))),
                'image/png',
            ),
        );
    }
    return canvas.convertToBlob({ type: 'image/png' });
}

function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
    if (typeof document === 'undefined') throw new Error('PNG export only works in a browser');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}
