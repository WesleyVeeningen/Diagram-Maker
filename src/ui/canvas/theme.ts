// The renderer's ChartTheme, built from the design tokens (architecture.md §4.6). The
// renderer never imports src/ui, so this is the one place that maps tokens to a chart.
import type { ChartTheme } from '../../render/index.ts';
import {
    categorical,
    chartSurface,
    diverging,
    font,
    fontSize,
    motion,
    otherSeries,
    radius,
    sequential,
    seriesCap,
    ui,
    type ThemeMode,
} from '../theme/tokens.ts';

// The theme on screen: the one the top bar forced, otherwise the system setting
export function currentThemeMode(): ThemeMode {
    const forced = document.documentElement.dataset.theme;
    if (forced === 'light' || forced === 'dark') return forced;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// Calls back whenever the theme on screen changes (the toggle or the system setting).
// Returns a function that stops watching.
export function watchThemeMode(onChange: (mode: ThemeMode) => void): () => void {
    let mode = currentThemeMode();
    const check = () => {
        const next = currentThemeMode();
        if (next === mode) return;
        mode = next;
        onChange(next);
    };
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
    });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener('change', check);
    return () => {
        observer.disconnect();
        media?.removeEventListener('change', check);
    };
}

// The hairline rule and the popover shadow only exist in tokens.css, so those two are read
// from the computed custom properties. They follow the theme on <html>, which is the same
// one `mode` names when it comes from currentThemeMode().
export function chartTheme(mode: ThemeMode): ChartTheme {
    const css = getComputedStyle(document.documentElement);
    const cssVar = (name: string) => css.getPropertyValue(name).trim();
    return {
        mode,
        categorical: categorical[mode],
        other: otherSeries[mode],
        seriesCap,
        sequential,
        diverging: {
            negative: diverging.negative,
            midpoint: diverging.midpoint[mode],
            positive: diverging.positive,
        },
        surface: chartSurface[mode],
        raised: ui[mode].raised,
        ink: ui[mode].ink1,
        ink2: ui[mode].ink2,
        ink3: ui[mode].ink3,
        grid: ui[mode].chartGrid,
        axis: ui[mode].chartAxis,
        rule: cssVar('--rule'),
        radius: radius.control,
        font: font.sans,
        monoFont: font.mono,
        fontSize: { xs: fontSize.xs, sm: fontSize.sm, md: fontSize.md },
        shadow: cssVar('--shadow-pop'),
        motion: { easeOut: motion.easeOut, fast: motion.fast },
    };
}
