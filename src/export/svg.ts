// SVG export: render's toSVG() made into a file that stands on its own. Colours are
// literal values on each element (CSS variables resolved), font stacks sit on every text
// element, and font files passed in are embedded as data URLs.
import { toSVG, type InteractionState, type Scene } from '../render/index.ts';
import { escapeXml } from '../render/svg.ts';
import { base64, withFonts, type EmbeddedFont } from './fonts.ts';

export interface SvgFileOptions {
    /** Selection and highlight to keep (dimmed marks stay dimmed). Hover is never exported. */
    state?: InteractionState;
    /** Written as the SVG's <title>, which viewers show as its name. */
    title?: string;
    fonts?: readonly EmbeddedFont[];
    /**
     * Value of a CSS variable, for colours given as `var(--name)`. Defaults to the page's
     * computed style; render's themes use literal colours, so this is a safety net.
     */
    resolveVar?: (name: string) => string;
}

/** The standalone SVG document as text. */
export function svgFileText(scene: Scene, options: SvgFileOptions = {}): string {
    const fonts = options.fonts ?? [];
    const state = options.state ? { ...options.state, hover: null } : undefined;
    let svg = toSVG(withFonts(scene, fonts), state);

    // Head: version, a title and the embedded fonts
    const head: string[] = [];
    if (options.title) head.push(`<title>${escapeXml(options.title)}</title>`);
    if (fonts.length) head.push(`<style>${fontFaces(fonts)}</style>`);
    svg = svg.replace(
        /^<svg ([^>]*)>/,
        (_match, attributes: string) => `<svg ${attributes} version="1.1">${head.join('')}`,
    );

    svg = inlineVars(svg, options.resolveVar ?? pageVar);
    return `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`;
}

/** The standalone SVG as a file, `image/svg+xml`. */
export function toSVGFile(scene: Scene, options: SvgFileOptions = {}): Blob {
    return new Blob([svgFileText(scene, options)], { type: 'image/svg+xml;charset=utf-8' });
}

const MIME = { truetype: 'font/ttf', opentype: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };

function fontFaces(fonts: readonly EmbeddedFont[]): string {
    return fonts
        .map((font) => {
            const format = font.format ?? 'truetype';
            const url = `data:${MIME[format]};base64,${base64(font.data)}`;
            return (
                `@font-face{font-family:"${font.family}";font-weight:${font.weight ?? 400};` +
                `src:url(${url}) format("${format}");}`
            );
        })
        .join('');
}

// Replace var(--name) or var(--name, fallback) in fill and stroke attributes (only there,
// so a label that reads "var(--x)" stays as it is)
function inlineVars(svg: string, resolve: (name: string) => string): string {
    return svg.replace(
        /\b(fill|stroke)="var\((--[\w-]+)\s*(?:,\s*([^)"]*))?\)"/g,
        (match, attribute: string, name: string, fallback: string | undefined) => {
            const value = resolve(name).trim() || fallback?.trim();
            if (!value) throw new Error(`Can't export the colour ${match}: ${name} has no value`);
            return `${attribute}="${escapeXml(value)}"`;
        },
    );
}

function pageVar(name: string): string {
    if (typeof document === 'undefined') return '';
    return getComputedStyle(document.documentElement).getPropertyValue(name);
}
