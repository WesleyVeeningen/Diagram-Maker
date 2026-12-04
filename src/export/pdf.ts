// PDF export: the SVG file drawn into a PDF as vectors (jsPDF + svg2pdf.js), one scene per
// page, scaled to fit inside the margins. Both libraries load on first use, so they stay
// out of the app's start-up bundle.
import type { Scene } from '../render/index.ts';
import { base64, type EmbeddedFont } from './fonts.ts';
import { svgFileText, type SvgFileOptions } from './svg.ts';

export interface PdfPage {
    scene: Scene;
    /** Printed above the chart. */
    title?: string;
}

export interface PdfOptions {
    /** `fit` makes each page the size of its chart. Defaults to A4. */
    pageSize?: 'a4' | 'letter' | 'fit';
    /** `auto` turns the page to match the chart's shape. */
    orientation?: 'portrait' | 'landscape' | 'auto';
    /** In points (1/72 inch). Defaults to 36 (half an inch), 0 for `fit`. */
    margin?: number;
    /** The document title in the PDF's properties. */
    title?: string;
    state?: SvgFileOptions['state'];
    /** TrueType fonts to embed. Without one, text is set in Helvetica / Courier (Latin-1 only). */
    fonts?: readonly EmbeddedFont[];
}

/** Points per CSS pixel: 72 pt per inch over 96 px per inch. */
export const PT_PER_PX = 0.75;

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;
const TITLE_SIZE = 14;
const TITLE_GAP = 10;

interface Layout {
    page: [number, number];
    orientation: 'portrait' | 'landscape';
    chart: { x: number; y: number; width: number; height: number };
    title?: { x: number; y: number };
}

/** Where a page puts its chart, in points. Pure, so it is tested on its own. */
export function pageLayout(scene: Scene, hasTitle: boolean, options: PdfOptions = {}): Layout {
    const size = options.pageSize ?? 'a4';
    const margin = options.margin ?? (size === 'fit' ? 0 : 36);
    const titleSpace = hasTitle ? TITLE_SIZE + TITLE_GAP : 0;
    const natural = { width: scene.width * PT_PER_PX, height: scene.height * PT_PER_PX };

    if (size === 'fit') {
        const page: [number, number] = [
            natural.width + margin * 2,
            natural.height + titleSpace + margin * 2,
        ];
        return {
            page,
            orientation: page[0] > page[1] ? 'landscape' : 'portrait',
            chart: { x: margin, y: margin + titleSpace, ...natural },
            title: hasTitle ? { x: margin, y: margin } : undefined,
        };
    }

    // A paper size, turned to the chart unless told otherwise
    const wide = scene.width > scene.height;
    const orientation =
        !options.orientation || options.orientation === 'auto'
            ? wide
                ? 'landscape'
                : 'portrait'
            : options.orientation;
    const [short, long] = PAGE_SIZES[size];
    const page: [number, number] = orientation === 'landscape' ? [long, short] : [short, long];

    // Scale the chart to fit the space left, keeping its shape, centred
    const room = { width: page[0] - margin * 2, height: page[1] - margin * 2 - titleSpace };
    const scale = Math.min(room.width / natural.width, room.height / natural.height);
    const width = natural.width * scale;
    const height = natural.height * scale;
    return {
        page,
        orientation,
        chart: { x: margin + (room.width - width) / 2, y: margin + titleSpace, width, height },
        title: hasTitle ? { x: margin, y: margin } : undefined,
    };
}

export async function toPDF(
    pages: Scene | readonly PdfPage[],
    options: PdfOptions = {},
): Promise<Blob> {
    const list: readonly PdfPage[] = Array.isArray(pages) ? pages : [{ scene: pages as Scene }];
    if (list.length === 0) throw new Error('A PDF needs at least one page');

    const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')]);
    const fonts = options.fonts ?? [];

    const first = pageLayout(list[0].scene, !!list[0].title, options);
    const doc = new jsPDF({
        unit: 'pt',
        format: first.page,
        orientation: first.orientation,
        compress: true,
    });
    if (options.title) doc.setProperties({ title: options.title });

    // Embed the fonts under their own family names, 600 and up as bold
    const styles = new Map<string, Map<'normal' | 'bold', string>>();
    for (const font of fonts) {
        const style = isBold(font.weight ?? 400) ? 'bold' : 'normal';
        const file = `${font.family}-${style}.ttf`;
        doc.addFileToVFS(file, base64(font.data));
        doc.addFont(file, font.family, style);
        if (!styles.has(font.family)) styles.set(font.family, new Map());
        styles.get(font.family)!.set(style, file);
    }
    // A family given in one weight stands in for the other, rather than falling back to Times
    for (const [family, files] of styles) {
        if (!files.has('bold')) doc.addFont(files.get('normal')!, family, 'bold');
        if (!files.has('normal')) doc.addFont(files.get('bold')!, family, 'normal');
    }
    // Text is set in the embedded families, or in the PDF's own Helvetica and Courier
    const families = {
        sans: fonts.find((font) => font.use === 'sans')?.family ?? 'helvetica',
        mono: fonts.find((font) => font.use === 'mono')?.family ?? 'courier',
    };

    for (let i = 0; i < list.length; i++) {
        const { scene, title } = list[i];
        const layout = i === 0 ? first : pageLayout(scene, !!title, options);
        if (i > 0) doc.addPage(layout.page, layout.orientation);

        if (title && layout.title) {
            doc.setFont(families.sans, 'normal');
            doc.setFontSize(TITLE_SIZE);
            doc.text(title, layout.title.x, layout.title.y, { baseline: 'top' });
        }

        // Only the PDF's families in the font stacks, so svg2pdf has nothing to guess
        const pdfScene = { ...scene, style: { ...scene.style, fonts: families } };
        const svg = svgFileText(pdfScene, { state: options.state });
        await svg2pdf(parseSvg(pdfWeights(svg)), doc, layout.chart);
    }
    return doc.output('blob');
}

function isBold(weight: number): boolean {
    return weight >= 600;
}

// svg2pdf only knows 400 and 700; any other weight drops the text to its Times fallback
function pdfWeights(svg: string): string {
    return svg.replace(
        /font-weight="(\d+)"/g,
        (_match, weight: string) => `font-weight="${isBold(Number(weight)) ? 700 : 400}"`,
    );
}

function parseSvg(text: string): Element {
    const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
    const error = parsed.querySelector('parsererror');
    if (error) throw new Error(`The chart's SVG is not valid: ${error.textContent}`);
    return parsed.documentElement;
}
