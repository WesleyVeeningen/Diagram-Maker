/// <reference lib="dom" />
// Builds the renderer's ChartTheme from the design tokens in tokens.ts. The hairline
// rule and the popover shadow only exist in tokens.css, so those two are read from the
// computed custom properties. src/ui/canvas (#19) will own the real version of this.

import type { ChartTheme } from '../../../src/render/index.ts';
import {
    categorical,
    diverging,
    font,
    fontSize,
    motion,
    otherSeries,
    radius,
    sequential,
    seriesCap,
    ui,
    chartSurface,
    type ThemeMode,
} from '../../../src/ui/theme/tokens.ts';

export function chartTheme(mode: ThemeMode): ChartTheme {
    document.documentElement.dataset.theme = mode;
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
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
        rule: v('--rule'),
        radius: radius.control,
        font: font.sans,
        monoFont: font.mono,
        fontSize: { xs: fontSize.xs, sm: fontSize.sm, md: fontSize.md },
        shadow: v('--shadow-pop'),
        motion: { easeOut: motion.easeOut, fast: motion.fast },
    };
}
