// SVG export on scenes from the real pipeline: well-formed XML that needs nothing else.
// The jsdom environment gives DOMParser; DuckDB's blocking build runs fine under it.
import type { Scene } from '../render/index.ts';
import { svgFileText, toSVGFile } from './svg.ts';
import { exampleSheet, sheetScenes } from './testing.ts';

function parse(text: string) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    return doc;
}

const ids = ['ex1', 'ex2', 'ex5', 'ex6', 'ex7', 'ex8', 'ex10'];
let scenes: Map<string, Scene>;

beforeAll(async () => {
    const list = await sheetScenes(ids.map(exampleSheet));
    scenes = new Map(ids.map((id, i) => [id, list[i]]));
});

describe('svgFileText', () => {
    it.each(ids)('%s parses as a standalone SVG document', (id) => {
        const scene = scenes.get(id)!;
        const text = svgFileText(scene);
        expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg ')).toBe(true);

        const doc = parse(text);
        const svg = doc.documentElement;
        expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(svg.getAttribute('version')).toBe('1.1');
        expect(svg.getAttribute('width')).toBe(String(scene.width));
        expect(svg.getAttribute('viewBox')).toBe(`0 0 ${scene.width} ${scene.height}`);

        // Nothing points outside the file: no stylesheets, variables or links
        expect(text).not.toMatch(/var\(|currentColor|href=|@import/);
        // Every clip it uses is defined in it
        for (const use of text.matchAll(/url\(#(\w+)\)/g))
            expect(doc.getElementById(use[1])).not.toBeNull();
        // Every painted element has a literal colour
        for (const el of svg.querySelectorAll('[fill]'))
            expect(el.getAttribute('fill')).toMatch(/^(#[0-9a-f]{3,8}|none|rgba?\(.+\))$/i);
        // Text carries its font stack and size
        const texts = [...svg.querySelectorAll('text')];
        expect(texts.length).toBeGreaterThan(0);
        for (const t of texts) {
            expect(t.getAttribute('font-family')).toBe(scene.style.fonts.sans);
            expect(Number(t.getAttribute('font-size'))).toBeGreaterThan(0);
        }
    });

    it('draws every mark that has a shape', () => {
        const scene = scenes.get('ex1')!;
        const doc = parse(svgFileText(scene));
        const bars = scene.marks.filter((m) => m.shape?.type === 'rect').length;
        expect(bars).toBe(3);
        // Background + bars, plus whatever rects the axes and headers use
        expect(doc.querySelectorAll('rect, path').length).toBeGreaterThanOrEqual(bars + 1);
        expect(doc.documentElement.textContent).toContain('Furniture');
    });

    it('writes a title, escaped', () => {
        const doc = parse(svgFileText(scenes.get('ex1')!, { title: 'Sales <by> "Category" & co' }));
        expect(doc.querySelector('svg > title')?.textContent).toBe('Sales <by> "Category" & co');
    });

    it('embeds font files and puts their family first', () => {
        const data = new Uint8Array([0, 1, 0, 0, 255]);
        const text = svgFileText(scenes.get('ex2')!, {
            fonts: [{ use: 'sans', family: 'Inter', data, weight: 600 }],
        });
        const doc = parse(text);
        const style = doc.querySelector('svg > style')!.textContent!;
        expect(style).toContain('@font-face{font-family:"Inter";font-weight:600;');
        expect(style).toContain('url(data:font/ttf;base64,AAEAAP8=) format("truetype")');
        expect(doc.querySelector('text')!.getAttribute('font-family')).toMatch(/^"Inter", /);
    });

    it('turns CSS variables in colours into their values', () => {
        const scene = scenes.get('ex1')!;
        const themed: Scene = { ...scene, background: 'var(--surface)' };
        const text = svgFileText(themed, {
            resolveVar: (name) => (name === '--surface' ? ' #fafafa ' : ''),
        });
        expect(text).toContain('fill="#fafafa"');
        expect(text).not.toContain('var(');
        expect(() => svgFileText(themed, { resolveVar: () => '' })).toThrow('--surface');
        expect(svgFileText({ ...scene, background: 'var(--none, #123)' })).toContain('fill="#123"');
    });

    it('keeps a selection dimmed and drops hover', () => {
        const scene = scenes.get('ex1')!;
        const key = scene.marks[0].key;
        const text = svgFileText(scene, { state: { selection: [key], hover: key } });
        expect(text).toContain(`opacity="${scene.style.dimOpacity}"`);
        expect(svgFileText(scene, { state: { hover: key } })).toBe(svgFileText(scene));
    });
});

describe('toSVGFile', () => {
    it('is an image/svg+xml file holding the same text', async () => {
        const scene = scenes.get('ex8')!;
        const file = toSVGFile(scene);
        expect(file.type).toBe('image/svg+xml;charset=utf-8');
        expect(await file.text()).toBe(svgFileText(scene));
    });
});
