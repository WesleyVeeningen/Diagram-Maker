// SVG backend: the same scene as a standalone SVG string, for PNG, SVG and PDF export.

import { targetAlpha } from './canvas.ts';
import { symbolPath } from './symbols.ts';
import type { InteractionState, Rect, RectShape, Scene, SceneNode, Shape } from './types.ts';

const n = (v: number) => String(Math.round(v * 100) / 100);

export function escapeXml(s: string): string {
    return s.replace(/[&<>"']/g, (c) =>
        c === '&'
            ? '&amp;'
            : c === '<'
              ? '&lt;'
              : c === '>'
                ? '&gt;'
                : c === '"'
                  ? '&quot;'
                  : '&apos;',
    );
}

export function toSVG(scene: Scene, state?: InteractionState): string {
    const alpha = targetAlpha(scene, state);
    const clips: string[] = [];
    const clipId = (r: Rect) => {
        const id = `c${clips.length}`;
        clips.push(
            `<clipPath id="${id}"><rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}"/></clipPath>`,
        );
        return id;
    };
    const fonts = scene.style.fonts;
    const body: string[] = [];
    body.push(
        `<rect width="${n(scene.width)}" height="${n(scene.height)}" fill="${scene.background}"/>`,
    );
    for (const node of scene.under) body.push(node2svg(node, fonts, clipId));

    for (const s of scene.series) {
        let a = s.marks.length ? 0 : 1;
        for (const id of s.marks) a = Math.max(a, alpha[id]);
        const op = a < 1 ? ` opacity="${n(a)}"` : '';
        body.push(
            `<g clip-path="url(#${clipId(s.clip)})"${op}>${s.shapes.map((sh) => node2svg(sh, fonts, clipId)).join('')}</g>`,
        );
    }
    const byPane = new Map<number, string[]>();
    for (const m of scene.marks) {
        if (!m.shape) continue;
        const pane = scene.panes[m.pane]?.clip ? m.pane : -1;
        let list = byPane.get(pane);
        if (!list) byPane.set(pane, (list = []));
        const a = alpha[m.id];
        const el = node2svg(m.shape, fonts, clipId);
        list.push(a < 1 ? `<g opacity="${n(a)}">${el}</g>` : el);
    }
    for (const [pane, list] of byPane)
        body.push(
            pane >= 0
                ? `<g clip-path="url(#${clipId(scene.panes[pane].rect)})">${list.join('')}</g>`
                : `<g>${list.join('')}</g>`,
        );
    for (const node of scene.over) body.push(node2svg(node, fonts, clipId));

    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${n(scene.width)}" height="${n(scene.height)}" viewBox="0 0 ${n(scene.width)} ${n(scene.height)}">` +
        (clips.length ? `<defs>${clips.join('')}</defs>` : '') +
        body.join('') +
        '</svg>'
    );
}

const BASELINE = {
    top: 'hanging',
    middle: 'central',
    bottom: 'text-after-edge',
    alphabetic: 'alphabetic',
} as const;
const ANCHOR = { left: 'start', center: 'middle', right: 'end' } as const;

function paintAttrs(s: { fill?: string; stroke?: string; strokeWidth?: number; opacity?: number }) {
    let out = ` fill="${s.fill ?? 'none'}"`;
    if (s.stroke) out += ` stroke="${s.stroke}" stroke-width="${n(s.strokeWidth ?? 1)}"`;
    if (s.opacity !== undefined && s.opacity !== 1) out += ` opacity="${n(s.opacity)}"`;
    return out;
}

function node2svg(
    node: SceneNode | Shape,
    fonts: Scene['style']['fonts'],
    clipId: (r: Rect) => string,
): string {
    switch (node.type) {
        case 'group': {
            const inner = node.children.map((c) => node2svg(c, fonts, clipId)).join('');
            return node.clip
                ? `<g clip-path="url(#${clipId(node.clip)})">${inner}</g>`
                : `<g>${inner}</g>`;
        }
        case 'line':
            return `<line x1="${n(node.x1)}" y1="${n(node.y1)}" x2="${n(node.x2)}" y2="${n(node.y2)}" stroke="${node.stroke}" stroke-width="${n(node.strokeWidth)}"/>`;
        case 'rect':
            return rect2svg(node);
        case 'circle':
            return `<circle cx="${n(node.cx)}" cy="${n(node.cy)}" r="${n(node.r)}"${paintAttrs(node)}/>`;
        case 'path':
            return `<path d="${node.d}"${paintAttrs(node)} stroke-linejoin="round" stroke-linecap="round"/>`;
        case 'symbol':
            return `<path d="${symbolPath(node.symbol, node.size)}" transform="translate(${n(node.cx)},${n(node.cy)})"${paintAttrs(node)} stroke-linecap="round"/>`;
        case 'text': {
            const family = node.font.family === 'mono' ? fonts.mono : fonts.sans;
            const rot = node.rotate
                ? ` transform="rotate(${n(node.rotate)} ${n(node.x)} ${n(node.y)})"`
                : '';
            return `<text x="${n(node.x)}" y="${n(node.y)}" fill="${node.fill}" font-family="${escapeXml(family)}" font-size="${node.font.size}" font-weight="${node.font.weight}" text-anchor="${ANCHOR[node.align]}" dominant-baseline="${BASELINE[node.baseline]}"${rot}>${escapeXml(node.text)}</text>`;
        }
    }
}

function rect2svg(r: RectShape): string {
    const radii = r.radii ?? [0, 0, 0, 0];
    const attrs = paintAttrs(r);
    if (radii.every((v) => v === 0))
        return `<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}"${attrs}/>`;
    if (radii.every((v) => v === radii[0]))
        return `<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}" rx="${n(radii[0])}"${attrs}/>`;
    // Different corners (a bar rounded on its data end only): draw it as a path.
    const [tl, tr, br, bl] = radii;
    const { x, y, width: w, height: h } = r;
    const d =
        `M${n(x + tl)},${n(y)}H${n(x + w - tr)}` +
        (tr ? `A${n(tr)},${n(tr)} 0 0 1 ${n(x + w)},${n(y + tr)}` : '') +
        `V${n(y + h - br)}` +
        (br ? `A${n(br)},${n(br)} 0 0 1 ${n(x + w - br)},${n(y + h)}` : '') +
        `H${n(x + bl)}` +
        (bl ? `A${n(bl)},${n(bl)} 0 0 1 ${n(x)},${n(y + h - bl)}` : '') +
        `V${n(y + tl)}` +
        (tl ? `A${n(tl)},${n(tl)} 0 0 1 ${n(x + tl)},${n(y)}` : '') +
        'Z';
    return `<path d="${d}"${attrs}/>`;
}
