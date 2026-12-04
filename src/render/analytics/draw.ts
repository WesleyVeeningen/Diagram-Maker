// Draws computed analytics onto a built scene: shaded regions go under the marks, lines
// and labels over them, and each item becomes a hoverable annotation with its tooltip.
// Pure: a new scene comes back, the one passed in is left alone.
import type {
    ChartTheme,
    FontSpec,
    LineShape,
    PaneScale,
    Rect,
    RectShape,
    Scene,
    SceneAnnotation,
    SceneNode,
    TextShape,
} from '../types.ts';
import type { AnalyticsResult, ReferenceGroup, TrendGroup } from './compute.ts';
import { drawModels } from './forecast/index.ts';

const DAY = 86_400_000;
// Pointer reach of a line, in px
export const LINE_REACH = 5;
// Samples along a curved trend line
const SAMPLES = 96;

function toPx(scale: PaneScale, value: number): number {
    const [d0, d1] = scale.domain;
    const [r0, r1] = scale.range;
    if (d1 === d0) return (r0 + r1) / 2;
    return r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

function fromPx(scale: PaneScale, px: number): number {
    const [d0, d1] = scale.domain;
    const [r0, r1] = scale.range;
    return d0 + ((px - r0) / (r1 - r0)) * (d1 - d0);
}

const crisp = (v: number) => Math.round(v) + 0.5;

export function drawAnalytics(scene: Scene, result: AnalyticsResult, theme: ChartTheme): Scene {
    const drawn = drawLines(scene, result, theme);
    return result.models ? drawModels(drawn, result.models, theme) : drawn;
}

function drawLines(scene: Scene, result: AnalyticsResult, theme: ChartTheme): Scene {
    if (result.groups.length === 0) return scene;
    const under: SceneNode[] = [];
    const over: SceneNode[] = [];
    const annotations: SceneAnnotation[] = [];
    const labelFont: FontSpec = { size: theme.fontSize.xs, weight: 500, family: 'sans' };
    // Shades of ink read on both themes; marks keep their own colours
    const lineColor = theme.ink2;
    const bandColor = theme.ink;

    // Extent of some marks across a pane, for Cell scope
    function cellExtent(rows: number[], pane: number, along: 'x' | 'y'): [number, number] | null {
        const set = new Set(rows);
        let low = Infinity;
        let high = -Infinity;
        for (const mark of scene.marks) {
            if (mark.pane !== pane || !set.has(mark.row)) continue;
            const b = mark.bounds;
            const [a, size] = along === 'x' ? [b.x, b.width] : [b.y, b.height];
            low = Math.min(low, a);
            high = Math.max(high, a + size);
        }
        if (!(high > low)) return null;
        const pad = high - low < 12 ? 6 : 2;
        return [low - pad, high + pad];
    }

    function drawReference(group: ReferenceGroup) {
        const kind = group.item.kind;
        for (const paneIndex of group.panes) {
            const pane = scene.panes[paneIndex];
            const scale = group.axis.orientation === 'y' ? pane?.y : pane?.x;
            if (!pane || !scale) continue;
            const rect = pane.rect;
            const horizontal = group.axis.orientation === 'y';
            // The span across the pane: the whole pane, or the cell's marks
            const crossAlong = horizontal ? 'x' : 'y';
            const span = group.cell
                ? cellExtent(group.cell, paneIndex, crossAlong)
                : horizontal
                  ? ([rect.x, rect.x + rect.width] as [number, number])
                  : ([rect.y, rect.y + rect.height] as [number, number]);
            if (!span) continue;
            const [s0, s1] = span;
            const inside = (px: number) =>
                horizontal
                    ? px >= rect.y - 0.5 && px <= rect.y + rect.height + 0.5
                    : px >= rect.x - 0.5 && px <= rect.x + rect.width + 0.5;

            for (const fill of group.fills) {
                const a = toPx(scale, fill.from);
                const b = toPx(scale, fill.to);
                const low = Math.max(Math.min(a, b), horizontal ? rect.y : rect.x);
                const high = Math.min(
                    Math.max(a, b),
                    horizontal ? rect.y + rect.height : rect.x + rect.width,
                );
                if (!(high > low)) continue;
                const shape: RectShape = horizontal
                    ? { type: 'rect', x: s0, y: low, width: s1 - s0, height: high - low }
                    : { type: 'rect', x: low, y: s0, width: high - low, height: s1 - s0 };
                shape.fill = bandColor;
                shape.opacity = 0.05 + 0.09 * fill.shade;
                under.push(shape);
                if (kind === 'referenceBand') {
                    annotations.push({
                        item: group.item.id,
                        kind,
                        pane: paneIndex,
                        hit: { type: 'rect', rect: shape as Rect },
                        color: bandColor,
                        tooltip: group.tooltip,
                        values: group.values,
                    });
                }
            }

            // Lines. A band draws none of its own: its edge only carries the label.
            const drawsLines = kind !== 'referenceBand';
            group.lines.forEach((line, index) => {
                const at = toPx(scale, line.value);
                if (!Number.isFinite(at) || !inside(at)) return;
                if (drawsLines) {
                    const shape: LineShape = horizontal
                        ? {
                              type: 'line',
                              x1: s0,
                              x2: s1,
                              y1: crisp(at),
                              y2: crisp(at),
                              stroke: lineColor,
                              strokeWidth: 1.5,
                          }
                        : {
                              type: 'line',
                              x1: crisp(at),
                              x2: crisp(at),
                              y1: s0,
                              y2: s1,
                              stroke: lineColor,
                              strokeWidth: 1.5,
                          };
                    over.push(shape);
                    // The main line of a line item answers hover; each cut of a distribution too
                    if (kind === 'distributionBand' || index === 0) {
                        annotations.push({
                            item: group.item.id,
                            kind,
                            pane: paneIndex,
                            hit: {
                                type: 'polyline',
                                points: horizontal ? [s0, at, s1, at] : [at, s0, at, s1],
                            },
                            color: lineColor,
                            tooltip: group.tooltip,
                            values: group.values,
                        });
                    }
                }
                // One label per line, in the first pane it is drawn in for Table scope
                if (!line.text || paneIndex !== group.panes[0]) return;
                const label: TextShape = horizontal
                    ? {
                          type: 'text',
                          x: s1 - 4,
                          y: at - 3,
                          text: line.text,
                          font: labelFont,
                          fill: theme.ink,
                          align: 'right',
                          baseline: 'bottom',
                      }
                    : {
                          type: 'text',
                          x: at + 4,
                          y: s0 + 4,
                          text: line.text,
                          font: labelFont,
                          fill: theme.ink,
                          align: 'left',
                          baseline: 'top',
                      };
                over.push(label);
            });
        }
    }

    function drawTrend(group: TrendGroup) {
        const pane = scene.panes[group.pane];
        if (!pane?.x || !pane.y) return;
        const { x, y } = pane;
        // A line per colour takes that colour; one line for every mark is ink
        const rows = new Set(group.marks);
        const color = group.perColor
            ? (scene.marks.find((m) => m.pane === group.pane && rows.has(m.row))?.color ??
              lineColor)
            : lineColor;
        const linear = group.fit.model.type === 'linear';
        const count = linear ? 2 : SAMPLES;
        const [px0, px1] = x.range;
        const points: number[] = [];
        const upper: number[] = [];
        const lower: number[] = [];
        for (let i = 0; i < count; i++) {
            const px = px0 + ((px1 - px0) * i) / (count - 1);
            const raw = fromPx(x, px);
            const value = group.time ? raw / DAY : raw;
            const predicted = group.fit.predict(value);
            if (!Number.isFinite(predicted)) continue;
            points.push(px, toPx(y, predicted));
            if (group.item.confidenceBands) {
                const interval = group.fit.interval(value, 0.95);
                if (interval) {
                    upper.push(px, toPx(y, interval[1]));
                    lower.push(px, toPx(y, interval[0]));
                }
            }
        }
        if (points.length < 4) return;
        const path = (xy: number[]) =>
            xy
                .map((v, i) =>
                    i % 2 === 0 ? `${i === 0 ? 'M' : 'L'}${v.toFixed(2)}` : `,${v.toFixed(2)}`,
                )
                .join('');
        const children: SceneNode[] = [];
        if (upper.length >= 4) {
            const back: number[] = [];
            for (let i = lower.length - 2; i >= 0; i -= 2) back.push(lower[i], lower[i + 1]);
            children.push({
                type: 'path',
                d: `${path([...upper, ...back])}Z`,
                fill: color,
                opacity: 0.1,
            });
            children.push({ type: 'path', d: path(upper), stroke: color, strokeWidth: 1 });
            children.push({ type: 'path', d: path(lower), stroke: color, strokeWidth: 1 });
        }
        children.push({ type: 'path', d: path(points), stroke: color, strokeWidth: 2 });
        over.push({ type: 'group', clip: pane.rect, children });
        annotations.push({
            item: group.item.id,
            kind: 'trendLine',
            pane: group.pane,
            hit: { type: 'polyline', points },
            color,
            tooltip: group.tooltip,
            values: group.fit.coefficients,
            stats: {
                rSquared: group.fit.rSquared,
                pValue: group.fit.pValue,
                coefficients: group.fit.coefficients,
                n: group.fit.n,
            },
        });
    }

    for (const group of result.groups) {
        if (group.type === 'reference') drawReference(group);
        else drawTrend(group);
    }

    return {
        ...scene,
        under: [...scene.under, ...under],
        over: [...scene.over, ...over],
        annotations: [...(scene.annotations ?? []), ...annotations],
    };
}

// The annotation under the pointer: the nearest line within reach, else a band under it.
// Lines win over bands, so a line on a band stays reachable.
export function hitAnnotation(scene: Scene, x: number, y: number): SceneAnnotation | null {
    let best: SceneAnnotation | null = null;
    let bestDistance = LINE_REACH;
    let band: SceneAnnotation | null = null;
    for (const annotation of scene.annotations ?? []) {
        const { hit } = annotation;
        if (hit.type === 'rect') {
            const r = hit.rect;
            if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height)
                band = annotation;
            continue;
        }
        const p = hit.points;
        for (let i = 0; i + 3 < p.length; i += 2) {
            const distance = segmentDistance(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]);
            if (distance <= bestDistance) {
                bestDistance = distance;
                best = annotation;
            }
        }
    }
    return best ?? band;
}

function segmentDistance(x: number, y: number, x1: number, y1: number, x2: number, y2: number) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length));
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
