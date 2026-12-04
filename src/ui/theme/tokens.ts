// Design tokens for Diagram Maker, for code that needs raw values (the chart
// renderer, canvas drawing, exports). Components should use the CSS custom
// properties in tokens.css instead. check-tokens.mjs keeps the two in sync.
// Rationale and usage rules: docs/design.md.

export type ThemeMode = 'light' | 'dark';

/** Cool graphite neutrals, OKLCH hue 250 at chroma 0.006. Index 0 is lightest. */
export const graphite = [
    '#fafcfe',
    '#f4f7fb',
    '#edf0f4',
    '#e3e7ea',
    '#d5d8db',
    '#bbbec1',
    '#95999c',
    '#727578',
    '#535659',
    '#3b3d40',
    '#292c2e',
    '#1c1e21',
    '#15171a',
    '#101214',
] as const;

/** UI accent. Reserved for interaction: focus, drop targets, the active shelf. Never a data color. */
export const vermilion = {
    50: '#fee9e4',
    400: '#f57050',
    500: '#ec4f27',
    600: '#d23f18',
    900: '#4b1f14',
} as const;

/** Chart surfaces the palettes were validated against. */
export const chartSurface: Record<ThemeMode, string> = {
    light: graphite[0],
    dark: graphite[11],
};

/**
 * Categorical palette, fixed order. Slots are assigned in sequence, never cycled.
 * The order is the colour-blind safety mechanism: do not reorder.
 * Validated (dataviz validator, OKLab ΔE×100): worst adjacent CVD 13.2 light / 11.2 dark,
 * normal-vision 22.2 / 19.4. Slots 1-3 also pass all-pairs (scatter, maps).
 */
export const categorical: Record<ThemeMode, readonly string[]> = {
    //       cobalt     viridian   ochre      plum       moss       cerulean   rust       heather
    light: ['#325ac2', '#0d8f73', '#d79700', '#a43687', '#679725', '#3bacda', '#ba4e25', '#aa84d4'],
    dark: ['#5981e0', '#23aa8a', '#cd9219', '#c35aa4', '#73a434', '#45a8d2', '#cf6139', '#ad87d7'],
};

export const categoricalNames = [
    'cobalt',
    'viridian',
    'ochre',
    'plum',
    'moss',
    'cerulean',
    'rust',
    'heather',
] as const;

/** Colour for the folded "Other" bucket once a chart runs out of slots. */
export const otherSeries: Record<ThemeMode, string> = {
    light: graphite[6],
    dark: graphite[7],
};

/**
 * Most series a chart form may colour before folding the rest into "Other".
 * Bars, lines and stacks only put neighbours side by side, so all 8 slots pass.
 * Scatter, bubble, maps and small multiples put any two series side by side,
 * and only the first 3 slots stay distinguishable there.
 */
export const seriesCap = { adjacent: 8, allPairs: 3 } as const;

/**
 * Colours for `count` series in a chart, in slot order. When `count` exceeds the
 * cap for the chart form, the last returned colour is the "Other" grey and the
 * caller folds every remaining series into that bucket.
 */
export function seriesColors(
    count: number,
    mode: ThemeMode,
    pairing: keyof typeof seriesCap = 'adjacent',
): string[] {
    const cap = seriesCap[pairing];
    const slots = categorical[mode];
    if (count <= cap) return slots.slice(0, count);
    return [...slots.slice(0, cap - 1), otherSeries[mode]];
}

/**
 * Sequential: one hue (cobalt), light to dark, steps 100-900.
 * In light mode low values take the light end; in dark mode reverse it so low
 * values recede into the dark surface.
 */
export const sequential = [
    '#e7effe',
    '#c5d8ff',
    '#a1bdf9',
    '#7d9fed',
    '#5981e0',
    '#3a63cd',
    '#284cac',
    '#1c3a8b',
    '#142b67',
] as const;

/** Diverging: rust (negative) to cobalt (positive) through a neutral grey. Equal steps per arm. */
export const diverging = {
    negative: ['#b74b21', '#d6673f', '#eb9070', '#f9b9a3', '#fee0d6'], // strongest first
    midpoint: { light: graphite[3], dark: graphite[9] },
    positive: ['#dde8ff', '#b4cbf9', '#89a9f1', '#5981e0', '#325ac2'], // weakest first
} as const;

/** Status: reserved meaning, never a series colour, always shown with an icon and a label. */
export const status = {
    good: '#1c8742',
    warning: '#e6ad00',
    serious: '#e16c10',
    critical: '#cc272e',
} as const;

export const font = {
    sans: '"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif',
    mono: '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace',
} as const;

/** Type scale in px. 13 is the UI body size: this is a dense tool, not a document. */
export const fontSize = { xs: 11, sm: 12, md: 13, lg: 15, xl: 18, xxl: 22 } as const;

/** 4px grid. */
export const space = { 0: 0, 1: 2, 2: 4, 3: 6, 4: 8, 5: 12, 6: 16, 7: 24, 8: 32, 9: 48 } as const;

export const radius = { pill: 2, control: 4, panel: 6 } as const;

export const motion = {
    easeOut: 'cubic-bezier(0.23, 1, 0.32, 1)',
    easeInOut: 'cubic-bezier(0.77, 0, 0.175, 1)',
    fast: 120,
    base: 180,
    slow: 240,
} as const;
