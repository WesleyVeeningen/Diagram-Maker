// buildScene: pane layout + rows + encoding in, scene graph out. Pure: no DOM, no clock.
//
// How the frame is laid out (VizQL's pane grid, vizql.md §4):
//
//   ┌ pad ─────────────────────────────────────────────────────────┐
//   │ corner           │ column headers, one band per depth        │
//   │ row headers │ y  │ ┌ pane ┬ pane ┬ pane ┐                     │
//   │ one column  │ ax │ ├ pane ┼ pane ┼ pane ┤  panes share size   │
//   │ per depth   │ is │ └──────┴──────┴──────┘                     │
//   │                  │ x axis (ticks + title), one per pane column │
//   └──────────────────────────────────────────────────────────────┘
//
// Heights are fixed first (header bands, x axis), which fixes the pane height and so the
// y ticks, which fix the y axis width, which fixes the pane width and the x ticks.

import { extent } from 'd3-array';
import { area as d3Area, line as d3Line } from 'd3-shape';
import type { Scalar } from '../spec/index.ts';
import { axisScale, type AxisScale } from './axes.ts';
import { colorScale, discreteDomain, shapeScale, sizeScale } from './color.ts';
import { approxMeasure, cssFont, fitText, formatValue } from './format.ts';
import { flattenHeaders, type HeaderGrid } from './headers.ts';
import type {
    Axis,
    BuildOptions,
    ChartTheme,
    FontSpec,
    MeasureText,
    Pane,
    PaneLayout,
    PaneScale,
    Rect,
    RenderEncoding,
    RenderMarkType,
    Row,
    Scene,
    SceneHeader,
    SceneLegend,
    SceneMark,
    SceneNode,
    SceneSeries,
    Shape,
    SymbolName,
    TextShape,
} from './types.ts';

const PAD = 8;
const HEADER_BAND = 26;
const HEADER_PAD = 8;
const HEADER_MAX = 200;
const TICK_GAP = 6;
const AXIS_TITLE = 18;
/** Bars never fill their slot (dataviz: cap at 24px, let the rest be air). */
const BAR_MAX = 24;
const BAR_FILL = 0.62;
/** Surface gap between touching marks. */
const GAP = 2;
const RADIUS = 4;
const DIM = 0.22;
/** Mark area in px² for circles, squares and shapes without a Size field. */
const DEFAULT_SIZE = 64;

/** Smallest and largest mark area in px² that Size maps to. */
function sizeRange(markType: RenderMarkType): [number, number] {
    return markType === 'circle' ? [16, 900] : [24, 900];
}

interface Ctx {
    layout: PaneLayout;
    rows: readonly Row[];
    enc: RenderEncoding;
    opts: BuildOptions;
    measure: (text: string, font: FontSpec) => number;
    measureText: MeasureText;
    font: (f: FontSpec) => string;
    label: (field: string) => string;
    fmt: (field: string, v: Scalar) => string;
}

export function buildScene(
    layout: PaneLayout,
    rows: readonly Row[],
    encoding: RenderEncoding,
    opts: BuildOptions,
): Scene {
    const { theme, size } = opts;
    const measureText = opts.measureText ?? approxMeasure;
    const font = (f: FontSpec) => cssFont(f, theme.font, theme.monoFont);
    const fields = encoding.fields ?? {};
    const ctx: Ctx = {
        layout,
        rows,
        enc: encoding,
        opts,
        measure: (text, f) => measureText(text, font(f)),
        measureText,
        font,
        label: (f) => fields[f]?.label ?? f,
        fmt: (f, v) => formatValue(v, fields[f]?.format),
    };

    const tickFont: FontSpec = { size: theme.fontSize.xs, weight: 400, family: 'sans' };
    const titleFont: FontSpec = { size: theme.fontSize.sm, weight: 500, family: 'sans' };
    const headerFont: FontSpec = { size: theme.fontSize.md, weight: 400, family: 'sans' };
    const outerHeaderFont: FontSpec = { ...headerFont, weight: 500 };
    const cornerFont: FontSpec = { size: theme.fontSize.xs, weight: 500, family: 'sans' };

    const rowH = flattenHeaders(layout.rowHeaders);
    const colH = flattenHeaders(layout.colHeaders);
    const nRows = Math.max(1, rowH.leaves.length, ...layout.panes.map((p) => p.row + 1));
    const nCols = Math.max(1, colH.leaves.length, ...layout.panes.map((p) => p.col + 1));
    const axesById = new Map(layout.axes.map((a) => [a.id, a]));
    const rowAxis: (Axis | undefined)[] = Array.from({ length: nRows });
    const colAxis: (Axis | undefined)[] = Array.from({ length: nCols });
    for (const p of layout.panes) {
        if (p.yAxis && !rowAxis[p.row]) rowAxis[p.row] = axesById.get(p.yAxis);
        if (p.xAxis && !colAxis[p.col]) colAxis[p.col] = axesById.get(p.xAxis);
    }
    const hasY = rowAxis.some(Boolean);
    const hasX = colAxis.some(Boolean);
    const markType = encoding.markType;
    const inset = markType === 'bar' || markType === 'area' ? 0 : 8;

    // Heights first.
    const colHeaderH = colH.depth * HEADER_BAND;
    const xAxisH = hasX ? TICK_GAP + tickFont.size + 4 + AXIS_TITLE + 2 : 0;
    const top = PAD + colHeaderH;
    const gridH = Math.max(0, size.height - top - xAxisH - PAD);
    const paneH = gridH / nRows;

    // y scales and the gutter they need.
    const yScales = new Map<string, AxisScale>();
    for (const a of rowAxis)
        if (a && !yScales.has(a.id))
            yScales.set(
                a.id,
                axisScale(a, fields[a.field], paneH - 2 * inset, measureText, font(tickFont)),
            );
    let yTickW = 0;
    for (const s of yScales.values())
        for (const t of s.ticks) yTickW = Math.max(yTickW, ctx.measure(t.label, tickFont));
    const yAxisW = hasY ? AXIS_TITLE + 4 + Math.ceil(yTickW) + TICK_GAP : 0;

    // Row header columns.
    const rowColW: number[] = [];
    for (const s of rowH.spans) {
        const f = s.depth < rowH.depth - 1 ? outerHeaderFont : headerFont;
        const w = ctx.measure(headerText(ctx, s.node), f) + 2 * HEADER_PAD;
        rowColW[s.depth] = Math.min(HEADER_MAX, Math.max(rowColW[s.depth] ?? 32, w));
    }
    if (colHeaderH > 0)
        rowH.fields.forEach((f, d) => {
            const w = ctx.measure(ctx.label(f), cornerFont) + 2 * HEADER_PAD;
            rowColW[d] = Math.min(HEADER_MAX, Math.max(rowColW[d], w));
        });
    const rowHeaderW = rowColW.reduce((a, b) => a + b, 0);
    const left = PAD + rowHeaderW + yAxisW;
    const gridW = Math.max(0, size.width - left - PAD);
    const paneW = gridW / nCols;
    const grid: Rect = { x: left, y: top, width: gridW, height: gridH };

    const xScales = new Map<string, AxisScale>();
    for (const a of colAxis)
        if (a && !xScales.has(a.id))
            xScales.set(
                a.id,
                axisScale(a, fields[a.field], paneW - 2 * inset, measureText, font(tickFont)),
            );

    const cellRect = (row: number, col: number): Rect => ({
        x: left + col * paneW,
        y: top + row * paneH,
        width: paneW,
        height: paneH,
    });

    const under: SceneNode[] = [];
    const over: SceneNode[] = [];
    const headers: SceneHeader[] = [];
    const sceneAxes: Scene['axes'] = [];
    const crisp = (v: number) => Math.round(v) + 0.5;
    const hline = (y: number, x1: number, x2: number, stroke: string) =>
        ({ type: 'line', x1, x2, y1: crisp(y), y2: crisp(y), stroke, strokeWidth: 1 }) as const;
    const vline = (x: number, y1: number, y2: number, stroke: string) =>
        ({ type: 'line', x1: crisp(x), x2: crisp(x), y1, y2, stroke, strokeWidth: 1 }) as const;

    // Gridlines per pane, along its axes.
    for (const p of layout.panes) {
        const r = cellRect(p.row, p.col);
        const ys = rowAxis[p.row] && yScales.get(rowAxis[p.row]!.id);
        const xs = colAxis[p.col] && xScales.get(colAxis[p.col]!.id);
        if (ys)
            for (const t of ys.ticks) {
                const y = r.y + r.height - inset - t.norm * (r.height - 2 * inset);
                under.push(hline(y, r.x, r.x + r.width, theme.grid));
            }
        if (xs)
            for (const t of xs.ticks) {
                const x = r.x + inset + t.norm * (r.width - 2 * inset);
                under.push(vline(x, r.y, r.y + r.height, theme.grid));
            }
    }

    // Pane dividers: between outer header groups, and between panes that each carry an
    // axis (small multiples, concatenated measures). Text tables rule every row.
    const rowBreaks = breaks(rowH, nRows, hasY || markType === 'text');
    const colBreaks = breaks(colH, nCols, hasX);
    const frameLeft = PAD;
    for (const r of rowBreaks)
        under.push(hline(top + r * paneH, frameLeft, left + gridW, theme.rule));
    for (const c of colBreaks)
        under.push(vline(left + c * paneW, PAD, top + gridH + (hasX ? xAxisH - 4 : 0), theme.rule));

    // Axes: y per pane row, x per pane column.
    for (let row = 0; row < nRows; row++) {
        const a = rowAxis[row];
        if (!a) continue;
        const s = yScales.get(a.id)!;
        const r = cellRect(row, 0);
        const ax = left - yAxisW;
        sceneAxes.push({ id: a.id, rect: { x: ax, y: r.y, width: yAxisW, height: r.height } });
        // A label that would spill into the next pane row is dropped, not moved: a label
        // off its gridline misreads the value.
        const half = tickFont.size / 2;
        for (const t of s.ticks) {
            const y = r.y + r.height - inset - t.norm * (r.height - 2 * inset);
            if (row > 0 && y - half < r.y) continue;
            if (row < nRows - 1 && y + half > r.y + r.height) continue;
            over.push(text(t.label, left - TICK_GAP, y, tickFont, theme.ink2, 'right', 'middle'));
        }
        const title = fitText(s.title, r.height - 8, font(titleFont), measureText);
        if (title)
            over.push({
                ...text(title, ax + AXIS_TITLE / 2, r.y + r.height / 2, titleFont, theme.ink2),
                rotate: -90,
            });
    }
    for (let col = 0; col < nCols; col++) {
        const a = colAxis[col];
        if (!a) continue;
        const s = xScales.get(a.id)!;
        const r = cellRect(0, col);
        const ay = top + gridH;
        sceneAxes.push({ id: a.id, rect: { x: r.x, y: ay, width: r.width, height: xAxisH } });
        // Same rule between pane columns; at the outer edge the label is nudged inside.
        for (const t of s.ticks) {
            let x = r.x + inset + t.norm * (r.width - 2 * inset);
            const half = ctx.measure(t.label, tickFont) / 2;
            if (col > 0 && x - half < r.x) continue;
            if (col < nCols - 1 && x + half > r.x + r.width) continue;
            if (col === nCols - 1) x = Math.min(x, size.width - 2 - half);
            over.push(text(t.label, x, ay + TICK_GAP, tickFont, theme.ink2, 'center', 'top'));
        }
        const title = fitText(s.title, r.width - 8, font(titleFont), measureText);
        if (title)
            over.push(
                text(
                    title,
                    r.x + r.width / 2,
                    ay + xAxisH - 2,
                    titleFont,
                    theme.ink2,
                    'center',
                    'bottom',
                ),
            );
    }

    // Row headers: one column per depth. The innermost sits against the panes, right
    // aligned like an axis label; outer groups read top-down.
    let hx = PAD;
    for (let d = 0; d < rowH.depth; d++) {
        const w = rowColW[d];
        const inner = d === rowH.depth - 1;
        const f = inner ? headerFont : outerHeaderFont;
        for (const s of rowH.spans.filter((sp) => sp.depth === d)) {
            const rect = {
                x: hx,
                y: top + s.start * paneH,
                width: w,
                height: (s.end - s.start) * paneH,
            };
            headers.push({ key: { axis: 'row', path: s.path.map((n) => n.value) }, rect });
            const label = fitText(
                headerText(ctx, s.node),
                w - 2 * HEADER_PAD,
                font(f),
                measureText,
            );
            if (!label || rect.height < f.size) continue;
            // Outer groups line up with their first row, so the eye reads across.
            const y = inner ? rect.y + rect.height / 2 : rect.y + Math.min(paneH, rect.height) / 2;
            over.push(
                inner
                    ? text(label, hx + w - HEADER_PAD, y, f, theme.ink, 'right', 'middle')
                    : text(label, hx + HEADER_PAD, y, f, theme.ink, 'left', 'middle'),
            );
        }
        if (colHeaderH > 0) {
            const title = fitText(
                ctx.label(rowH.fields[d]),
                w - 2 * HEADER_PAD,
                font(cornerFont),
                measureText,
            );
            if (title)
                over.push(
                    text(
                        title,
                        hx + HEADER_PAD,
                        top - HEADER_BAND / 2,
                        cornerFont,
                        theme.ink2,
                        'left',
                        'middle',
                    ),
                );
        }
        hx += w;
    }

    // Column headers: one band per depth, labels centred over their panes.
    for (const s of colH.spans) {
        const f = s.depth < colH.depth - 1 ? outerHeaderFont : headerFont;
        const rect = {
            x: left + s.start * paneW,
            y: PAD + s.depth * HEADER_BAND,
            width: (s.end - s.start) * paneW,
            height: HEADER_BAND,
        };
        headers.push({ key: { axis: 'col', path: s.path.map((n) => n.value) }, rect });
        const label = fitText(headerText(ctx, s.node), rect.width - 8, font(f), measureText);
        if (label)
            over.push(
                text(
                    label,
                    rect.x + rect.width / 2,
                    rect.y + rect.height / 2,
                    f,
                    theme.ink,
                    'center',
                    'middle',
                ),
            );
    }
    if (colH.depth > 0) under.push(hline(top, left, left + gridW, theme.rule));

    // Marks.
    const marks: SceneMark[] = [];
    const series: SceneSeries[] = [];
    const color = colorScale(
        encoding.color,
        rows,
        markType,
        theme,
        encoding.color && fields[encoding.color.field],
    );
    const keyFields = encoding.key ?? defaultKey(encoding, rowH, colH);
    const tooltipFields = tooltipFieldList(encoding, layout);
    const paneTitle = (p: Pane) =>
        [...(rowH.leaves[p.row] ?? []), ...(colH.leaves[p.col] ?? [])].map((n) =>
            headerText(ctx, n),
        );

    const newMark = (p: Pane, paneIndex: number, ri: number, fill: string): SceneMark => {
        const row = rows[ri];
        const key = keyFields.map((f) => row[f] ?? null);
        const title = [...paneTitle(p)];
        if (encoding.color?.type === 'discrete')
            title.push(ctx.fmt(encoding.color.field, row[encoding.color.field] ?? null));
        return {
            id: -1,
            row: ri,
            key,
            keyId: JSON.stringify(key),
            pane: paneIndex,
            bounds: { x: 0, y: 0, width: 0, height: 0 },
            color: fill,
            tooltip: {
                title: title.join(' · ') || ctx.label(markType),
                rows: tooltipFields.map((f) => ({
                    label: ctx.label(f),
                    value: ctx.fmt(f, row[f] ?? null),
                })),
            },
        };
    };

    const mc: MarkCtx = {
        ctx,
        cellRect,
        rowAxis,
        colAxis,
        yScales,
        xScales,
        inset,
        color: color.color,
        newMark,
        push: (m) => {
            m.id = marks.length;
            marks.push(m);
        },
        marks,
        series,
        over,
        grid,
        labelFont: { size: theme.fontSize.xs, weight: 400, family: 'sans' },
        textFont: { size: theme.fontSize.sm, weight: 400, family: 'sans' },
    };
    if (markType === 'bar') buildBars(mc);
    else if (markType === 'line' || markType === 'area') buildLines(mc, markType);
    else buildPoints(mc);

    // Zero baseline for bars and areas, over the gridlines.
    if (markType === 'bar' || markType === 'area')
        for (const p of layout.panes) {
            const r = cellRect(p.row, p.col);
            const ys = rowAxis[p.row] && yScales.get(rowAxis[p.row]!.id);
            const xs = colAxis[p.col] && xScales.get(colAxis[p.col]!.id);
            const along = barAxisOf(encoding, !!xs, !!ys);
            if (along === 'y' && ys)
                under.push(
                    hline(
                        r.y + r.height - inset - ys.zero * (r.height - 2 * inset),
                        r.x,
                        r.x + r.width,
                        theme.axis,
                    ),
                );
            if (along === 'x' && xs)
                under.push(
                    vline(
                        r.x + inset + xs.zero * (r.width - 2 * inset),
                        r.y,
                        r.y + r.height,
                        theme.axis,
                    ),
                );
        }

    const legends: SceneLegend[] = [];
    if (color.legend) legends.push(color.legend);
    const sameField = encoding.shape && encoding.shape.field === encoding.color?.field;
    if (encoding.shape && sameField && color.legend) {
        // One field on colour and shape: one legend with both.
        const sh = shapeScale(encoding.shape, rows);
        for (const e of color.legend.entries)
            e.symbol = sh.shape({ [encoding.shape.field]: e.value });
    } else if (encoding.shape) {
        const sh = shapeScale(encoding.shape, rows);
        legends.push({
            title: ctx.label(encoding.shape.field),
            kind: 'categorical' as const,
            entries: sh.domain.map((v) => ({
                label: ctx.fmt(encoding.shape!.field, v),
                color: theme.ink2,
                value: v,
                symbol: sh.shape({ [encoding.shape!.field]: v }),
            })),
        });
    }

    // Size: only marks drawn as glyphs scale with it (not bars, lines, areas or text).
    const sized = markType === 'circle' || markType === 'square' || markType === 'shape';
    if (encoding.size && sized) legends.push(sizeLegend(ctx, encoding.size, markType));

    // Clip a pane only when something pokes out of it: clipping costs a save/restore.
    const panes: Scene['panes'] = layout.panes.map((p, index) => {
        const rect = cellRect(p.row, p.col);
        const xs = colAxis[p.col] && xScales.get(colAxis[p.col]!.id);
        const ys = rowAxis[p.row] && yScales.get(rowAxis[p.row]!.id);
        return {
            index,
            rect,
            clip: false,
            ...(xs ? { x: paneScale(xs, [rect.x + inset, rect.x + rect.width - inset]) } : {}),
            ...(ys ? { y: paneScale(ys, [rect.y + rect.height - inset, rect.y + inset]) } : {}),
        };
    });
    for (const m of marks) {
        const r = panes[m.pane].rect;
        const b = m.bounds;
        if (
            b.x < r.x ||
            b.y < r.y ||
            b.x + b.width > r.x + r.width ||
            b.y + b.height > r.y + r.height
        )
            panes[m.pane].clip = true;
    }

    return {
        width: size.width,
        height: size.height,
        background: theme.surface,
        markType,
        under,
        over,
        panes,
        marks,
        series,
        headers,
        axes: sceneAxes,
        legends,
        style: {
            hover: theme.ink,
            surface: theme.surface,
            dimOpacity: DIM,
            fonts: { sans: theme.font, mono: theme.monoFont },
        },
    };
}

function paneScale(s: AxisScale, range: [number, number]): PaneScale {
    return { axis: s.axis.id, field: s.axis.field, time: s.time, domain: s.domain, range };
}

/** A few sizes for the legend: each member (discrete), or the smallest to the largest value. */
function sizeLegend(
    ctx: Ctx,
    enc: NonNullable<RenderEncoding['size']>,
    markType: RenderMarkType,
): SceneLegend {
    const theme = ctx.opts.theme;
    const sizeOf = sizeScale(enc, ctx.rows, sizeRange(markType), DEFAULT_SIZE);
    const symbol: SymbolName = markType === 'square' ? 'square' : 'circle';
    let values: Scalar[];
    if (enc.type === 'discrete') {
        values = discreteDomain(ctx.rows, enc.field, enc.domain);
    } else {
        const numbers = ctx.rows.map((r) => r[enc.field]).filter((v) => typeof v === 'number');
        const [lo = 0, hi = 0] = extent(numbers);
        values = lo === hi ? [hi] : [lo, (lo + hi) / 2, hi];
    }
    return {
        title: ctx.label(enc.field),
        kind: 'size',
        entries: values.map((value) => ({
            label: ctx.fmt(enc.field, value),
            color: theme.ink3,
            value,
            symbol,
            size: sizeOf({ [enc.field]: value }),
        })),
    };
}

function text(
    value: string,
    x: number,
    y: number,
    font: FontSpec,
    fill: string,
    align: TextShape['align'] = 'center',
    baseline: TextShape['baseline'] = 'middle',
): TextShape {
    return { type: 'text', x, y, text: value, font, fill, align, baseline };
}

function headerText(ctx: Ctx, node: { field: string; value: Scalar; label?: string }): string {
    return node.label ?? ctx.fmt(node.field, node.value);
}

/** Leaf indices where a divider goes: outer group boundaries, or every boundary. */
function breaks(h: HeaderGrid, n: number, every: boolean): number[] {
    if (every) return Array.from({ length: n - 1 }, (_, i) => i + 1);
    if (h.depth < 2) return [];
    const out = new Set<number>();
    for (const s of h.spans) if (s.depth < h.depth - 1 && s.start > 0) out.add(s.start);
    return [...out].sort((a, b) => a - b);
}

function defaultKey(enc: RenderEncoding, rowH: HeaderGrid, colH: HeaderGrid): string[] {
    const out = [...rowH.fields, ...colH.fields];
    if (enc.color?.type === 'discrete') out.push(enc.color.field);
    if (enc.shape) out.push(enc.shape.field);
    out.push(...(enc.detail ?? []));
    if (enc.path) out.push(enc.path);
    return [...new Set(out)];
}

function tooltipFieldList(enc: RenderEncoding, layout: PaneLayout): string[] {
    const out: string[] = [];
    for (const a of layout.axes) out.push(a.field);
    if (enc.color?.type === 'continuous') out.push(enc.color.field);
    if (enc.size) out.push(enc.size.field);
    out.push(...(enc.label ?? []), ...(enc.tooltip ?? []));
    return [...new Set(out)];
}

function barAxisOf(enc: RenderEncoding, hasX: boolean, hasY: boolean): 'x' | 'y' | null {
    if (hasX && hasY) return enc.barAxis ?? 'y';
    if (hasY) return 'y';
    if (hasX) return 'x';
    return null;
}

// ─── Mark builders ───────────────────────────────────────────────────────────────────

interface MarkCtx {
    ctx: Ctx;
    cellRect(row: number, col: number): Rect;
    rowAxis: (Axis | undefined)[];
    colAxis: (Axis | undefined)[];
    yScales: Map<string, AxisScale>;
    xScales: Map<string, AxisScale>;
    inset: number;
    color(row: Row): string;
    newMark(p: Pane, paneIndex: number, row: number, fill: string): SceneMark;
    push(m: SceneMark): void;
    marks: SceneMark[];
    series: SceneSeries[];
    over: SceneNode[];
    grid: Rect;
    labelFont: FontSpec;
    textFont: FontSpec;
}

interface PanePos {
    rect: Rect;
    xs?: AxisScale;
    ys?: AxisScale;
    /** px for a value along x / y, NaN when there is no axis or the value is missing. */
    px(v: Scalar): number;
    py(v: Scalar): number;
}

function panePos(mc: MarkCtx, p: Pane): PanePos {
    const rect = mc.cellRect(p.row, p.col);
    const xa = mc.colAxis[p.col];
    const ya = mc.rowAxis[p.row];
    const xs = xa && mc.xScales.get(xa.id);
    const ys = ya && mc.yScales.get(ya.id);
    const i = mc.inset;
    return {
        rect,
        xs,
        ys,
        px: (v) => (xs ? rect.x + i + xs.norm(v) * (rect.width - 2 * i) : NaN),
        py: (v) => (ys ? rect.y + rect.height - i - ys.norm(v) * (rect.height - 2 * i) : NaN),
    };
}

function num(v: Scalar | undefined): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function labelText(mc: MarkCtx, row: Row): string {
    const fields = mc.ctx.enc.label ?? [];
    return fields.map((f) => mc.ctx.fmt(f, row[f] ?? null)).join(' · ');
}

function buildBars(mc: MarkCtx) {
    const { ctx } = mc;
    const stack = ctx.enc.stack ?? true;
    ctx.layout.panes.forEach((p, paneIndex) => {
        const pos = panePos(mc, p);
        const along = barAxisOf(ctx.enc, !!pos.xs, !!pos.ys);
        const { rect } = pos;
        if (!along) {
            // No axis at all: a bar has nothing to grow along, so it fills the cell.
            for (const ri of p.marks) {
                const fill = mc.color(ctx.rows[ri]);
                const m = mc.newMark(p, paneIndex, ri, fill);
                const r = insetRect(rect, GAP / 2);
                m.shape = { type: 'rect', ...r, fill };
                m.bounds = r;
                mc.push(m);
            }
            return;
        }
        const vertical = along === 'y';
        const valueScale = vertical ? pos.ys! : pos.xs!;
        const valueField = valueScale.axis.field;
        const toPx = vertical ? pos.py : pos.px;
        const crossScale = vertical ? pos.xs : pos.ys;
        const crossPx = (row: Row) =>
            crossScale
                ? (vertical ? pos.px : pos.py)(row[crossScale.axis.field] ?? null)
                : vertical
                  ? rect.x + rect.width / 2
                  : rect.y + rect.height / 2;
        const zeroPx = vertical
            ? rect.y + rect.height - mc.inset - valueScale.zero * (rect.height - 2 * mc.inset)
            : rect.x + mc.inset + valueScale.zero * (rect.width - 2 * mc.inset);

        // Thickness: a share of the slot, capped.
        let slot = vertical ? rect.width : rect.height;
        if (crossScale) {
            const centers = [
                ...new Set([...p.marks].map((ri) => Math.round(crossPx(ctx.rows[ri]) * 10) / 10)),
            ]
                .filter(Number.isFinite)
                .sort((a, b) => a - b);
            for (let i = 1; i < centers.length; i++)
                slot = Math.min(slot, centers[i] - centers[i - 1]);
        }
        const thick = Math.max(1, Math.min(BAR_MAX, slot * BAR_FILL));

        // Stack per cross position, positives up and negatives down, in row order.
        interface Seg {
            m: SceneMark;
            c: number;
            v0: number;
            v1: number;
            group: string;
        }
        const segs: Seg[] = [];
        const acc = new Map<string, { pos: number; neg: number }>();
        for (const ri of p.marks) {
            const row = ctx.rows[ri];
            const fill = mc.color(row);
            const m = mc.newMark(p, paneIndex, ri, fill);
            const v = num(row[valueField]);
            const c = crossPx(row);
            const group = `${Math.round(c * 10)}:${v < 0 ? '-' : '+'}`;
            let v0 = 0;
            if (stack) {
                const a = acc.get(group) ?? { pos: 0, neg: 0 };
                v0 = v < 0 ? a.neg : a.pos;
                if (v < 0) a.neg += v;
                else a.pos += v;
                acc.set(group, a);
            }
            segs.push({ m, c, v0, v1: v0 + v, group });
        }
        const outer = new Map<string, Seg>();
        for (const s of segs) {
            const prev = outer.get(s.group);
            if (!prev || Math.abs(s.v1) >= Math.abs(prev.v1)) outer.set(s.group, s);
        }

        for (const s of segs) {
            const a = s.v0 === 0 ? zeroPx : toPx(s.v0);
            const b = toPx(s.v1);
            if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(s.c)) continue;
            const isOuter = outer.get(s.group) === s;
            const atBase = s.v0 === 0;
            // Surface gap between stacked segments: each inner edge gives up half of it.
            const dir = Math.sign(b - a) || -1;
            const start = a + (atBase || !stack ? 0 : (dir * GAP) / 2);
            const end = b - (isOuter || !stack ? 0 : (dir * GAP) / 2);
            const lo = Math.min(start, end);
            const len = Math.max(0, Math.abs(end - start));
            const r = Math.min(RADIUS, thick / 2, len);
            const positive = s.v1 >= s.v0;
            let radii: [number, number, number, number] = [0, 0, 0, 0];
            if (isOuter || !stack)
                radii = vertical
                    ? positive
                        ? [r, r, 0, 0]
                        : [0, 0, r, r]
                    : positive
                      ? [0, r, r, 0]
                      : [r, 0, 0, r];
            const box = vertical
                ? { x: s.c - thick / 2, y: lo, width: thick, height: len }
                : { x: lo, y: s.c - thick / 2, width: len, height: thick };
            s.m.shape = { type: 'rect', ...box, radii, fill: s.m.color };
            s.m.bounds = vertical
                ? { ...box, y: Math.min(box.y, zeroPx - 1), height: Math.max(box.height, 1) }
                : { ...box, width: Math.max(box.width, 1) };
            mc.push(s.m);

            // A stacked segment shows its label inside, when the text fits
            const segmented = stack && segs.length > 1;
            const label = labelText(mc, ctx.rows[s.m.row]);
            if (label && segmented) {
                const font = mc.labelFont;
                const width = ctx.measure(label, font);
                const fits = vertical
                    ? width + 6 <= thick && font.size + 4 <= len
                    : width + 8 <= len && font.size + 4 <= thick;
                if (fits) {
                    const cx = box.x + box.width / 2;
                    const cy = box.y + box.height / 2;
                    const ink = inkOn(s.m.color, ctx.opts.theme);
                    mc.over.push(textAt(label, cx, cy, font, ink, 'center', 'middle'));
                }
            } else if (label) {
                // Value at the tip of an unstacked bar
                const tip = positive ? Math.max(start, end) : Math.min(start, end);
                mc.over.push(
                    vertical
                        ? textAt(
                              label,
                              s.c,
                              positive ? Math.min(start, end) - 4 : Math.max(start, end) + 4,
                              mc.labelFont,
                              ctx.opts.theme.ink2,
                              'center',
                              positive ? 'bottom' : 'top',
                          )
                        : textAt(
                              label,
                              tip + (positive ? 4 : -4),
                              s.c,
                              mc.labelFont,
                              ctx.opts.theme.ink2,
                              positive ? 'left' : 'right',
                              'middle',
                          ),
                );
            }
        }
    });
}

/** Whichever of the theme's surface and ink reads best on a mark's fill. */
function inkOn(fill: string, theme: ChartTheme): string {
    const light = luminance(fill) > 0.4;
    const surfaceIsDark = luminance(theme.surface) < luminance(theme.ink);
    const dark = surfaceIsDark ? theme.surface : theme.ink;
    const bright = surfaceIsDark ? theme.ink : theme.surface;
    return light ? dark : bright;
}

/** Relative luminance of a #rrggbb colour, 0 (black) to 1 (white). Other formats count as mid. */
function luminance(color: string): number {
    const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
    if (!hex) return 0.5;
    const channel = (at: number) => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function textAt(
    value: string,
    x: number,
    y: number,
    font: FontSpec,
    fill: string,
    align: TextShape['align'],
    baseline: TextShape['baseline'],
): TextShape {
    return { type: 'text', x, y, text: value, font, fill, align, baseline };
}

function insetRect(r: Rect, by: number): Rect {
    return {
        x: r.x + by,
        y: r.y + by,
        width: Math.max(0, r.width - 2 * by),
        height: Math.max(0, r.height - 2 * by),
    };
}

/**
 * Lines and areas. One series per colour and detail value. With an axis on both sides
 * the series lives in one pane. With only a value axis (a discrete date on Columns, say)
 * the points sit at pane centres and the line runs across the panes of that row.
 */
function buildLines(mc: MarkCtx, kind: 'line' | 'area') {
    const { ctx } = mc;
    const theme = ctx.opts.theme;
    const stack = kind === 'area' && (ctx.enc.stack ?? true);
    const seriesFields = [
        ...(ctx.enc.color?.type === 'discrete' ? [ctx.enc.color.field] : []),
        ...(ctx.enc.detail ?? []),
    ];

    interface Pt {
        m: SceneMark;
        x: number;
        y: number;
        base: number;
        order: number;
        value: number;
    }
    interface Group {
        key: string;
        clip: Rect;
        vertical: boolean;
        pane: number;
        pts: Pt[];
        fill: string;
    }
    const groups = new Map<string, Group>();
    const stacks = new Map<string, number[]>(); // per band + position: [pos, neg]

    ctx.layout.panes.forEach((p, paneIndex) => {
        const pos = panePos(mc, p);
        const { rect } = pos;
        // The value runs along y unless only x has an axis.
        const vertical = !!pos.ys || !pos.xs;
        const valueScale = vertical ? pos.ys : pos.xs;
        const crossScale = vertical ? pos.xs : pos.ys;
        const band = crossScale ? `p${paneIndex}` : vertical ? `r${p.row}` : `c${p.col}`;
        const clip = crossScale
            ? rect
            : vertical
              ? { x: mc.grid.x, y: rect.y, width: mc.grid.width, height: rect.height }
              : { x: rect.x, y: mc.grid.y, width: rect.width, height: mc.grid.height };
        const zero = valueScale
            ? vertical
                ? rect.y + rect.height - mc.inset - valueScale.zero * (rect.height - 2 * mc.inset)
                : rect.x + mc.inset + valueScale.zero * (rect.width - 2 * mc.inset)
            : NaN;

        for (const ri of p.marks) {
            const row = ctx.rows[ri];
            const fill = mc.color(row);
            const m = mc.newMark(p, paneIndex, ri, fill);
            const skey = band + '|' + JSON.stringify(seriesFields.map((f) => row[f] ?? null));
            let g = groups.get(skey);
            if (!g) {
                g = { key: skey, clip, vertical, pane: paneIndex, pts: [], fill };
                groups.set(skey, g);
            }
            const cross = crossScale
                ? (vertical ? pos.px : pos.py)(row[crossScale.axis.field] ?? null)
                : vertical
                  ? rect.x + rect.width / 2
                  : rect.y + rect.height / 2;
            const value = valueScale ? num(row[valueScale.axis.field]) : 0;
            let v0 = 0;
            if (stack && valueScale) {
                const sk = `${band}:${Math.round(cross * 10)}`;
                const a = stacks.get(sk) ?? [0, 0];
                v0 = value < 0 ? a[1] : a[0];
                a[value < 0 ? 1 : 0] += value;
                stacks.set(sk, a);
            }
            const toPx = vertical ? pos.py : pos.px;
            const at = valueScale
                ? toPx(v0 + value)
                : vertical
                  ? rect.y + rect.height / 2
                  : rect.x + rect.width / 2;
            const base = valueScale ? (v0 === 0 ? zero : toPx(v0)) : at;
            const order = ctx.enc.path ? orderValue(row[ctx.enc.path] ?? null) : cross;
            const x = vertical ? cross : at;
            const y = vertical ? at : cross;
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            m.bounds = { x: x - 4, y: y - 4, width: 8, height: 8 };
            g.pts.push({ m, x, y, base, order, value });
        }
    });

    for (const g of groups.values()) {
        g.pts.sort((a, b) => a.order - b.order);
        const sIndex = mc.series.length;
        const shapes: Shape[] = [];
        if (kind === 'area' && g.pts.length > 1) {
            const gen = g.vertical
                ? d3Area<Pt>()
                      .x((d) => d.x)
                      .y0((d) => d.base)
                      .y1((d) => d.y)
                : d3Area<Pt>()
                      .y((d) => d.y)
                      .x0((d) => d.base)
                      .x1((d) => d.x);
            shapes.push({
                type: 'path',
                d: gen(g.pts) ?? '',
                fill: g.fill,
                opacity: stack ? 0.32 : 0.12,
            });
        }
        if (g.pts.length > 1) {
            const d =
                d3Line<Pt>()
                    .x((p) => p.x)
                    .y((p) => p.y)(g.pts) ?? '';
            shapes.push({ type: 'path', d, stroke: g.fill, strokeWidth: 2 });
        } else if (g.pts.length === 1) {
            const pt = g.pts[0];
            shapes.push({
                type: 'circle',
                cx: pt.x,
                cy: pt.y,
                r: 4,
                fill: g.fill,
                stroke: theme.surface,
                strokeWidth: 2,
            });
        }
        const ids: number[] = [];
        for (const pt of g.pts) {
            pt.m.series = sIndex;
            mc.push(pt.m);
            ids.push(pt.m.id);
        }
        mc.series.push({ pane: g.pane, clip: g.clip, shapes, marks: ids });

        // Label the last point of each series.
        const last = g.pts[g.pts.length - 1];
        const label = last ? labelText(mc, ctx.rows[last.m.row]) : '';
        if (label)
            mc.over.push(
                textAt(label, last.x + 6, last.y, mc.labelFont, theme.ink2, 'left', 'middle'),
            );
    }
}

function orderValue(v: Scalar): number {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
        const t = Date.parse(v);
        return Number.isNaN(t) ? 0 : t;
    }
    return 0;
}

/** Circle, square, shape and text: one glyph at the mark's position. */
function buildPoints(mc: MarkCtx) {
    const { ctx } = mc;
    const theme = ctx.opts.theme;
    const markType = ctx.enc.markType;
    const sizeOf = sizeScale(ctx.enc.size, ctx.rows, sizeRange(markType), DEFAULT_SIZE);
    const shapes = shapeScale(ctx.enc.shape, ctx.rows);

    ctx.layout.panes.forEach((p, paneIndex) => {
        const pos = panePos(mc, p);
        const { rect } = pos;
        const cell = !pos.xs && !pos.ys;
        const n = p.marks.length;
        let i = 0;
        for (const ri of p.marks) {
            const row = ctx.rows[ri];
            const fill = mc.color(row);
            const m = mc.newMark(p, paneIndex, ri, fill);
            let x = pos.xs ? pos.px(row[pos.xs.axis.field] ?? null) : rect.x + rect.width / 2;
            let y = pos.ys ? pos.py(row[pos.ys.axis.field] ?? null) : rect.y + rect.height / 2;
            const k = i++;
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

            if (markType === 'text') {
                const font = mc.textFont;
                const value = labelText(mc, row) || 'Abc';
                const numeric = (ctx.enc.label ?? []).some((f) => typeof row[f] === 'number');
                // Several marks in one cell stack as lines, like a crosstab with a split.
                const lh = font.size + 6;
                if (cell) y += (k - (n - 1) / 2) * lh;
                const align = cell && numeric ? 'right' : 'center';
                if (align === 'right') x = rect.x + rect.width - 12;
                const w = ctx.measure(value, font);
                const shown = fitText(value, rect.width - 8, ctx.font(font), ctx.measureText);
                m.shape = textAt(shown, x, y, font, theme.ink, align, 'middle');
                m.bounds = {
                    x: align === 'right' ? x - w - 2 : x - w / 2 - 2,
                    y: y - lh / 2,
                    width: w + 4,
                    height: lh,
                };
            } else if (markType === 'square' && cell) {
                // Heat map cell: fills the pane, with the surface gap between neighbours.
                const r = insetRect(rect, GAP / 2);
                m.shape = { type: 'rect', ...r, fill };
                m.bounds = r;
            } else if (markType === 'square') {
                const side = Math.sqrt(sizeOf(row));
                const r = { x: x - side / 2, y: y - side / 2, width: side, height: side };
                m.shape = { type: 'rect', ...r, fill, stroke: theme.surface, strokeWidth: 1 };
                m.bounds = r;
            } else if (markType === 'circle') {
                const r = Math.max(2, Math.sqrt(sizeOf(row) / Math.PI));
                // Surface ring keeps overlapping dots legible.
                m.shape = {
                    type: 'circle',
                    cx: x,
                    cy: y,
                    r,
                    fill,
                    stroke: theme.surface,
                    strokeWidth: 1,
                };
                m.bounds = { x: x - r, y: y - r, width: 2 * r, height: 2 * r };
            } else {
                const symbol = shapes.shape(row);
                const size = sizeOf(row);
                const r = Math.sqrt(size) * 0.75;
                m.shape =
                    symbol === 'times'
                        ? {
                              type: 'symbol',
                              symbol,
                              cx: x,
                              cy: y,
                              size,
                              stroke: fill,
                              strokeWidth: 2,
                          }
                        : { type: 'symbol', symbol, cx: x, cy: y, size, fill };
                m.bounds = { x: x - r, y: y - r, width: 2 * r, height: 2 * r };
            }
            mc.push(m);

            const label = markType !== 'text' && !cell ? labelText(mc, row) : '';
            if (label)
                mc.over.push(
                    textAt(
                        label,
                        m.bounds.x + m.bounds.width + 4,
                        y,
                        mc.labelFont,
                        theme.ink2,
                        'left',
                        'middle',
                    ),
                );
        }
    });
}
