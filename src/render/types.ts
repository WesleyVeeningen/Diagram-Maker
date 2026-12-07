// Types for the renderer: what it takes in (pane layout, rows, encoding, theme) and the
// scene graph it hands to the Canvas and SVG backends.
//
// `PaneLayout`, `HeaderNode` and `AxisId` are the pane layout as docs/architecture.md §4.4
// sketches it. The compiler (#13) landed with its own richer shape (`PaneGrid` from
// assemble()); `fromPaneGrid()` in compiled.ts converts it to this one, so the renderer,
// its fixtures and the compiler all work together.

import type { Id, Scalar } from '../spec/index.ts';

// ─── Compiler output (architecture.md §4.4) ──────────────────────────────────────────

export type AxisId = string;

/**
 * One header in the nested row or column header tree, outer to inner. The leaves, in
 * order, are the pane rows (for row headers) or pane columns (for column headers).
 * Not spelled out in §4.4; this is the smallest shape that works.
 */
export interface HeaderNode {
    field: Id;
    value: Scalar;
    /** Display text. Falls back to the formatted value. */
    label?: string;
    /**
     * Leaves only: pane lines this header covers. Concatenated measures give each header
     * tuple one line per axis (Region × (Sales + Profit)). Defaults to 1.
     */
    span?: number;
    children: HeaderNode[];
}

export interface PaneLayout {
    rowHeaders: HeaderNode[]; // nested tree, outer to inner
    colHeaders: HeaderNode[];
    panes: {
        row: number;
        col: number;
        /** Indices into the rows array: one row is one mark. */
        marks: Uint32Array;
        xAxis?: AxisId;
        yAxis?: AxisId;
        layer: number;
    }[];
    axes: {
        id: AxisId;
        field: Id;
        orientation: 'x' | 'y';
        /** Numbers for a quantitative axis, ISO date strings for a time axis. */
        domain: [number, number] | [string, string];
        sharedBy: 'column' | 'row' | 'pane';
    }[];
}

export type Pane = PaneLayout['panes'][number];
export type Axis = PaneLayout['axes'][number];

// ─── Renderer input ──────────────────────────────────────────────────────────────────

/** One query result row, keyed by column (field id). One row is one mark. */
export type Row = Readonly<Record<string, Scalar>>;

/** Mark types the renderer draws. `auto` is resolved by the compiler before it gets here. */
export type RenderMarkType = 'bar' | 'line' | 'area' | 'circle' | 'square' | 'text' | 'shape';

/**
 * How a value is written. A d3-format specifier (",.0f"), or one of the presets.
 * `date` / `month` / `year` and `{ time }` (a d3-time-format specifier, UTC) take ISO strings.
 * `integer` writes a number with no thousands separator, for date parts: 2023, not 2,023.
 */
export type ValueFormat =
    | 'number'
    | 'integer'
    | 'compact'
    | 'currency'
    | 'percent'
    | 'date'
    | 'month'
    | 'year'
    | { d3: string }
    | { time: string };

export interface FieldInfo {
    label?: string;
    format?: ValueFormat;
}

export interface ColorEncoding {
    field: Id;
    type: 'discrete' | 'continuous';
    /** Discrete: member order, which fixes each member's slot. Defaults to sorted values. */
    domain?: Scalar[];
    /** Continuous: defaults to diverging when the values cross zero, else sequential. */
    scheme?: 'sequential' | 'diverging';
}

/**
 * The visual encoding for one Marks card layer. The compiler's `ResolvedEncodings` will
 * map onto this; until it exists this is the renderer's own shape.
 */
export interface RenderEncoding {
    markType: RenderMarkType;
    color?: ColorEncoding;
    /**
     * Field mapped to mark area (circle, square, shape). Continuous by default; a
     * discrete field gets ordered sizes, one step per member.
     */
    size?: { field: Id; type?: 'discrete' | 'continuous'; domain?: Scalar[] };
    /** Discrete field mapped to a glyph (shape marks). */
    shape?: { field: Id; domain?: Scalar[] };
    /** Text shown on the mark. For text marks this is the mark. */
    label?: Id[];
    /** Discrete fields that split marks without encoding them. */
    detail?: Id[];
    /** Extra fields for the tooltip. Axis and encoded fields are always listed. */
    tooltip?: Id[];
    /** Order in which line and area points join. Defaults to the x position. */
    path?: Id;
    /** Stack bars and areas. Defaults to on for bar and area. */
    stack?: boolean;
    /** Which axis a bar grows along when a pane has both. Defaults to y. */
    barAxis?: 'x' | 'y';
    /**
     * Fields whose values form a mark's key. Defaults to every header field plus the
     * discrete color, shape and detail fields.
     */
    key?: Id[];
    /** Labels and formats per field. */
    fields?: Record<Id, FieldInfo>;
}

/** Raw colors and fonts. src/ui builds this from tokens.ts; render never imports ui. */
export interface ChartTheme {
    mode: 'light' | 'dark';
    /** Categorical slots in fixed order. */
    categorical: readonly string[];
    /** Colour for the folded "Other" bucket. */
    other: string;
    /** Series caps: `adjacent` for bars, lines, areas; `allPairs` for the rest. */
    seriesCap: { adjacent: number; allPairs: number };
    /** Light to dark. Reversed in dark mode. */
    sequential: readonly string[];
    /** Negative (strongest first), midpoint, positive (weakest first). */
    diverging: { negative: readonly string[]; midpoint: string; positive: readonly string[] };
    surface: string;
    raised: string;
    ink: string;
    ink2: string;
    ink3: string;
    grid: string;
    axis: string;
    rule: string;
    /** Corner radius for the tooltip. */
    radius: number;
    font: string;
    monoFont: string;
    fontSize: { xs: number; sm: number; md: number };
    shadow: string;
    motion: { easeOut: string; fast: number };
}

export interface Size {
    width: number;
    height: number;
}

/** Width of `text` in px at `font` (a CSS font shorthand). */
export type MeasureText = (text: string, font: string) => number;

export interface BuildOptions {
    theme: ChartTheme;
    size: Size;
    /** Real text metrics (canvas measureText). Defaults to a Plex Sans approximation. */
    measureText?: MeasureText;
}

// ─── Scene graph ─────────────────────────────────────────────────────────────────────

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface FontSpec {
    size: number;
    weight: 400 | 500 | 600;
    family: 'sans' | 'mono';
}

export interface RectShape {
    type: 'rect';
    x: number;
    y: number;
    width: number;
    height: number;
    /** Corner radii: top-left, top-right, bottom-right, bottom-left. */
    radii?: [number, number, number, number];
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
}

export interface LineShape {
    type: 'line';
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke: string;
    strokeWidth: number;
}

export interface PathShape {
    type: 'path';
    d: string;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
}

export interface CircleShape {
    type: 'circle';
    cx: number;
    cy: number;
    r: number;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
}

export type SymbolName =
    'circle' | 'square' | 'triangle' | 'diamond' | 'cross' | 'wye' | 'star' | 'times';

export interface SymbolShape {
    type: 'symbol';
    symbol: SymbolName;
    cx: number;
    cy: number;
    /** Area in px². */
    size: number;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
}

export interface TextShape {
    type: 'text';
    x: number;
    y: number;
    text: string;
    font: FontSpec;
    fill: string;
    align: 'left' | 'center' | 'right';
    baseline: 'top' | 'middle' | 'bottom' | 'alphabetic';
    /** Rotation in degrees around (x, y). */
    rotate?: number;
}

export type Shape = RectShape | LineShape | PathShape | CircleShape | SymbolShape | TextShape;

export interface GroupNode {
    type: 'group';
    clip?: Rect;
    children: SceneNode[];
}

export type SceneNode = Shape | GroupNode;

/** A mark's key: its tuple of dimension values (architecture.md §4.6). */
export type MarkKey = Scalar[];

export interface TooltipRow {
    label: string;
    value: string;
}

export interface SceneMark {
    /** Index in `scene.marks`. */
    id: number;
    /** Index into the rows array. */
    row: number;
    key: MarkKey;
    /** `JSON.stringify(key)`, for set lookups. */
    keyId: string;
    pane: number;
    /** What is painted. Line and area points have none until hovered. */
    shape?: Shape;
    /** Hover outline and point dot. */
    bounds: Rect;
    /** Series colour, for the tooltip key. */
    color: string;
    /** Index in `scene.series` for line and area points. */
    series?: number;
    tooltip: { title: string; rows: TooltipRow[] };
}

/** A line or area: one path joining several marks. */
export interface SceneSeries {
    pane: number;
    /** A pane, or a whole row or column of panes when the line runs across them. */
    clip: Rect;
    shapes: Shape[];
    marks: number[];
}

/**
 * Where values sit along one axis of a pane, so overlays (src/render/analytics) can place
 * reference lines and trend lines the way the marks were placed.
 */
export interface PaneScale {
    axis: AxisId;
    /** The column the axis reads. */
    field: string;
    /** Values are ISO dates, and `domain` counts ms since the epoch. */
    time: boolean;
    /** The axis domain after rounding to ticks. */
    domain: [number, number];
    /** px where domain[0] and domain[1] sit. */
    range: [number, number];
}

export interface ScenePane {
    index: number;
    rect: Rect;
    /** Some mark pokes out of the pane, so the backends clip to it. */
    clip: boolean;
    x?: PaneScale;
    y?: PaneScale;
}

export type HeaderKey = { axis: 'row' | 'col'; path: Scalar[] };

export interface SceneHeader {
    key: HeaderKey;
    rect: Rect;
}

export interface SceneAxis {
    id: AxisId;
    rect: Rect;
}

export interface LegendEntry {
    label: string;
    color: string;
    value: Scalar;
    symbol?: SymbolName;
    /** Size legends only: the mark area in px² for this value. */
    size?: number;
}

export interface SceneLegend {
    title: string;
    kind: 'categorical' | 'sequential' | 'diverging' | 'size';
    entries: LegendEntry[];
    /** Sequential and diverging only: the ramp from the first entry to the last, evenly spaced. */
    stops?: string[];
}

/** A reference line, band or trend line drawn with the marks (src/render/analytics, #29). */
export interface SceneAnnotation {
    /** The analytics item it draws. */
    item: Id;
    kind: 'referenceLine' | 'referenceBand' | 'distributionBand' | 'trendLine';
    pane: number;
    /** Where the pointer finds it: a polyline as x, y pairs (lines), or a rectangle (bands). */
    hit: { type: 'polyline'; points: number[] } | { type: 'rect'; rect: Rect };
    color: string;
    tooltip: { title: string; rows: TooltipRow[] };
    /** What it shows in axis units: a line's value, a band's edges, a distribution's cuts. */
    values: number[];
    /** Trend lines: the fit. */
    stats?: { rSquared: number; pValue: number; coefficients: number[]; n: number };
}

export interface Scene {
    width: number;
    height: number;
    background: string;
    markType: RenderMarkType;
    /** Gridlines and pane dividers: drawn under the marks. */
    under: SceneNode[];
    /** Axes, headers and labels: drawn over the marks. */
    over: SceneNode[];
    panes: ScenePane[];
    marks: SceneMark[];
    series: SceneSeries[];
    headers: SceneHeader[];
    axes: SceneAxis[];
    legends: SceneLegend[];
    /** Analytics overlays that answer hover, in drawing order. */
    annotations?: SceneAnnotation[];
    /** Hover outline and dimming colours, so the backends need no theme. */
    style: {
        hover: string;
        surface: string;
        dimOpacity: number;
        fonts: { sans: string; mono: string };
    };
}

/** Ephemeral interaction state. Never stored in the spec. */
export interface InteractionState {
    hover?: MarkKey | null;
    selection?: MarkKey[];
    highlight?: MarkKey[];
}
