// Design tokens for Diagram Maker, for code that needs raw values (the chart
// renderer, canvas drawing, exports). Components should use the CSS custom
// properties in tokens.css instead. check-tokens.mjs keeps the two in sync.
// Rationale and usage rules: docs/design.md.

export type ThemeMode = 'light' | 'dark';

/**
 * Surfaces and ink per theme: near-black and white with hairline rules.
 * Light is faintly cool, dark is neutral.
 */
export const ui = {
    light: {
        app: '#fafafb',
        panel: '#f6f6f8',
        canvas: '#ffffff',
        sunken: '#efeff1',
        raised: '#ffffff',
        ink1: '#111113',
        ink2: '#45454d',
        ink3: '#6a6a73',
        chartGrid: '#ededef',
        chartAxis: '#c7c7cc',
    },
    dark: {
        app: '#0b0b0d',
        panel: '#0e0e0f',
        canvas: '#09090a',
        sunken: '#151517',
        raised: '#18181a',
        ink1: '#f5f5f5',
        ink2: '#b3b3b3',
        ink3: '#8c8c8c',
        chartGrid: '#18181a',
        chartAxis: '#34343a',
    },
} as const satisfies Record<ThemeMode, Record<string, string>>;

/**
 * UI accent, ultraviolet (OKLCH hue 292). Reserved for interaction: focus, drop targets,
 * the active tab, the one primary button. Never a data colour. 500 is the fill (black text
 * on it), 600 the ink on light surfaces, 400 the ink on dark ones.
 */
export const violet = {
    50: '#f3f0ff',
    300: '#bfafff',
    400: '#ae96ff',
    500: '#9d7cff',
    600: '#733bde',
    700: '#5623ae',
} as const;

/** Chart surfaces the palettes were validated against. */
export const chartSurface: Record<ThemeMode, string> = {
    light: ui.light.canvas,
    dark: ui.dark.canvas,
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
    light: '#8e8e93',
    dark: '#6e6e73',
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
    midpoint: { light: '#e3e3e6', dark: '#2e2e32' },
    positive: ['#dde8ff', '#b4cbf9', '#89a9f1', '#5981e0', '#325ac2'], // weakest first
} as const;

/**
 * Status: reserved meaning, never a series colour, always shown with an icon and a label.
 * Each mode has its own steps so status text stays readable on its surfaces.
 */
export const status = {
    light: { good: '#0e7a4a', warning: '#8a6000', serious: '#b4530a', critical: '#c9202c' },
    dark: { good: '#30d158', warning: '#ffd60a', serious: '#ff9f33', critical: '#ff6b66' },
} as const satisfies Record<ThemeMode, Record<string, string>>;

/** The platform's own UI fonts: SF Pro and SF Mono on a Mac, Segoe UI and Consolas on Windows. */
export const font = {
    sans: '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif',
    mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
} as const;

/** Type scale in px. 13 is the UI body size: this is a dense tool, not a document. */
export const fontSize = { xs: 11, sm: 12, md: 13, lg: 15, xl: 18, xxl: 22 } as const;

/** 4px grid. */
export const space = { 0: 0, 1: 2, 2: 4, 3: 6, 4: 8, 5: 12, 6: 16, 7: 24, 8: 32, 9: 48 } as const;

export const radius = { pill: 6, control: 7, panel: 9, window: 13 } as const;

export const motion = {
    easeOut: 'cubic-bezier(0.165, 0.84, 0.44, 1)',
    easeOutStrong: 'cubic-bezier(0.19, 1, 0.22, 1)',
    easeInOut: 'cubic-bezier(0.77, 0, 0.175, 1)',
    fast: 150,
    base: 200,
    slow: 240,
} as const;
