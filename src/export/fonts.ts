// Fonts to embed in an SVG or PDF file. The app draws with the platform's own UI fonts
// (SF Pro, Segoe UI), which we can't ship, so files name them as a font stack and the
// viewer's fallback takes over. Pass a font file here to make a file look the same
// everywhere; for PDF it is also the only way to get text outside Latin-1 (Łódź, 東京).
import type { Scene } from '../render/index.ts';

export interface EmbeddedFont {
    /** Which of the scene's two font stacks it stands in for. */
    use: 'sans' | 'mono';
    /** Family name, like "Inter". */
    family: string;
    /** The font file. PDF needs TrueType (.ttf); SVG takes any web format. */
    data: ArrayBuffer | Uint8Array;
    /** 400 by default. The PDF uses 600 and up as bold. */
    weight?: number;
    format?: 'truetype' | 'opentype' | 'woff' | 'woff2';
}

export function bytesOf(data: ArrayBuffer | Uint8Array): Uint8Array {
    return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export function base64(data: ArrayBuffer | Uint8Array): string {
    const bytes = bytesOf(data);
    // In slices, so a large font file doesn't overflow the argument list
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

/** The scene with each embedded family put in front of the font stack it replaces. */
export function withFonts(scene: Scene, fonts: readonly EmbeddedFont[]): Scene {
    if (fonts.length === 0) return scene;
    const stack = (use: 'sans' | 'mono', current: string) => {
        const family = fonts.find((font) => font.use === use)?.family;
        return family ? `"${family}", ${current}` : current;
    };
    const current = scene.style.fonts;
    return {
        ...scene,
        style: {
            ...scene.style,
            fonts: { sans: stack('sans', current.sans), mono: stack('mono', current.mono) },
        },
    };
}
