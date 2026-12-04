// Draws forecasts and box plots onto a built scene, after the reference lines (draw.ts).
// Forecasts: the prediction interval as a shaded band from the last actual value, a joint
// from the last actual point to the first estimate, and estimate marks set apart (a ring
// on line points, lighter glyphs and bars) when Color isn't already showing them. Box
// plots: a box per scope group under the marks, optionally hiding all but the outliers.
// Pure: a new scene comes back.
import type {
    ChartTheme,
    PaneScale,
    PathShape,
    Rect,
    Scene,
    SceneMark,
    SceneNode,
    Shape,
} from '../../types.ts';
import type { BoxGroup } from './boxplot.ts';
import type { ForecastGroup } from './forecast.ts';

export interface ModelsDrawing {
    forecasts: ForecastGroup[];
    boxes: BoxGroup[];
    // Color shows Actual and Estimate, so estimates need no other marker
    forecastOnColor: boolean;
}

function toPx(scale: PaneScale, value: number): number {
    const [d0, d1] = scale.domain;
    const [r0, r1] = scale.range;
    if (d1 === d0) return (r0 + r1) / 2;
    return r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

const crisp = (v: number) => Math.round(v) + 0.5;

const path = (points: [number, number][]) =>
    points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join('');

export function drawModels(scene: Scene, models: ModelsDrawing, theme: ChartTheme): Scene {
    if (models.forecasts.length === 0 && models.boxes.length === 0) return scene;
    const under: SceneNode[] = [];
    const over: SceneNode[] = [];
    const marks: SceneMark[] = [...scene.marks];
    const byRow = new Map<number, number[]>();
    scene.marks.forEach((mark, i) => byRow.set(mark.row, [...(byRow.get(mark.row) ?? []), i]));
    const lines = scene.markType === 'line' || scene.markType === 'area';

    for (const group of models.forecasts) {
        const pane = scene.panes[group.pane];
        if (!pane?.x || !pane.y) continue;
        const { x, y } = pane;
        const estimate = group.points
            .flatMap((p) => byRow.get(p.row) ?? [])
            .map((i) => marks[i])
            .find((m) => m.pane === group.pane);
        const color = estimate?.color ?? theme.ink2;
        const start: [number, number] = [toPx(x, group.last.at), toPx(y, group.last.value)];

        // The interval: a band that opens from the last actual value
        const upper: [number, number][] = [start];
        const lower: [number, number][] = [start];
        for (const p of group.points) {
            if (p.low === null || p.high === null) continue;
            const px = toPx(x, p.at);
            upper.push([px, toPx(y, p.high)]);
            lower.push([px, toPx(y, p.low)]);
        }
        const children: SceneNode[] = [];
        if (upper.length > 1) {
            const band: PathShape = {
                type: 'path',
                d: `${path([...upper, ...lower.slice(1).reverse()])}Z`,
                fill: color,
                opacity: 0.14,
            };
            children.push(band);
        }
        // Lines: the estimate series starts where the actual one ends
        const first = group.points[0];
        if (lines && first && models.forecastOnColor) {
            over.push({
                type: 'group',
                clip: pane.rect,
                children: [
                    {
                        type: 'path',
                        d: path([start, [toPx(x, first.at), toPx(y, first.value)]]),
                        stroke: color,
                        strokeWidth: 2,
                    },
                ],
            });
        }
        if (children.length > 0) under.push({ type: 'group', clip: pane.rect, children });

        // Estimate marks: the interval in the tooltip, and set apart when Color doesn't
        const label = group.level === null ? null : `${Math.round(group.level * 100)}% interval`;
        for (const point of group.points) {
            for (const i of byRow.get(point.row) ?? []) {
                const mark = marks[i];
                const rows = [...mark.tooltip.rows];
                if (label && point.interval)
                    rows.push({
                        label: label.replace(/^./, (c) => c.toUpperCase()),
                        value: point.interval,
                    });
                let shape: Shape | undefined = mark.shape;
                if (!models.forecastOnColor) {
                    if (shape && shape.type !== 'text' && shape.type !== 'line')
                        shape = { ...shape, opacity: 0.5 };
                    if (lines) {
                        const b = mark.bounds;
                        over.push({
                            type: 'circle',
                            cx: b.x + b.width / 2,
                            cy: b.y + b.height / 2,
                            r: 3,
                            fill: theme.surface,
                            stroke: mark.color,
                            strokeWidth: 1.5,
                        });
                    }
                }
                marks[i] = {
                    ...mark,
                    ...(shape ? { shape } : {}),
                    tooltip: { ...mark.tooltip, rows },
                };
            }
        }
    }

    for (const group of models.boxes) drawBox(group);

    function cellExtent(
        rows: number[],
        paneIndex: number,
        along: 'x' | 'y',
    ): [number, number] | null {
        const set = new Set(rows);
        let low = Infinity;
        let high = -Infinity;
        for (const mark of scene.marks) {
            if (mark.pane !== paneIndex || !set.has(mark.row)) continue;
            const b = mark.bounds;
            const [a, size] = along === 'x' ? [b.x, b.width] : [b.y, b.height];
            low = Math.min(low, a);
            high = Math.max(high, a + size);
        }
        return high > low ? [low, high] : null;
    }

    function drawBox(group: BoxGroup) {
        const vertical = group.axis.orientation === 'y';
        const outliers = new Set(group.outliers);
        for (const paneIndex of group.panes) {
            const pane = scene.panes[paneIndex];
            const scale = vertical ? pane?.y : pane?.x;
            if (!pane || !scale) continue;
            const rect = pane.rect;
            const span = group.cell
                ? cellExtent(group.cell, paneIndex, vertical ? 'x' : 'y')
                : vertical
                  ? ([rect.x, rect.x + rect.width] as [number, number])
                  : ([rect.y, rect.y + rect.height] as [number, number]);
            if (!span) continue;
            const centre = (span[0] + span[1]) / 2;
            const width = Math.max(8, Math.min(48, (span[1] - span[0]) * 0.6));
            const at = (v: number) => toPx(scale, v);
            const { q1, median, q3, low, high } = group.stats;
            // (along the axis, across it) → x, y
            const point = (along: number, across: number): [number, number] =>
                vertical ? [across, along] : [along, across];
            const segment = (
                a0: number,
                c0: number,
                a1: number,
                c1: number,
                width: number,
                stroke: string,
            ) => {
                const [x1, y1] = point(a0, c0);
                const [x2, y2] = point(a1, c1);
                return { type: 'line' as const, x1, y1, x2, y2, stroke, strokeWidth: width };
            };
            const boxA = [at(q1), at(q3)].sort((a, b) => a - b);
            const box: Rect = vertical
                ? { x: centre - width / 2, y: boxA[0], width, height: boxA[1] - boxA[0] }
                : { x: boxA[0], y: centre - width / 2, width: boxA[1] - boxA[0], height: width };
            const cap = width / 2;
            under.push({
                type: 'group',
                clip: rect,
                children: [
                    segment(at(low), crisp(centre), at(q1), crisp(centre), 1, theme.ink2),
                    segment(at(q3), crisp(centre), at(high), crisp(centre), 1, theme.ink2),
                    segment(
                        crisp(at(low)),
                        centre - cap / 2,
                        crisp(at(low)),
                        centre + cap / 2,
                        1,
                        theme.ink2,
                    ),
                    segment(
                        crisp(at(high)),
                        centre - cap / 2,
                        crisp(at(high)),
                        centre + cap / 2,
                        1,
                        theme.ink2,
                    ),
                    { type: 'rect', ...box, fill: theme.ink, opacity: 0.08 },
                    { type: 'rect', ...box, stroke: theme.ink2, strokeWidth: 1 },
                    segment(
                        crisp(at(median)),
                        centre - width / 2,
                        crisp(at(median)),
                        centre + width / 2,
                        2,
                        theme.ink,
                    ),
                ],
            });
            if (!group.item.hideUnderlyingMarks) continue;
            const members = new Set(group.marks);
            marks.forEach((mark, i) => {
                if (mark.pane !== paneIndex || !members.has(mark.row) || outliers.has(mark.row))
                    return;
                const copy = { ...mark };
                delete copy.shape;
                marks[i] = copy;
            });
        }
    }

    return {
        ...scene,
        under: [...scene.under, ...under],
        over: [...scene.over, ...over],
        marks,
    };
}
