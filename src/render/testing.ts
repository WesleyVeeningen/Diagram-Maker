// A fixed ChartTheme for unit tests: the real one is built from tokens in src/ui, which
// render must not import. Values here only need to be distinct, not on-brand.

import type { ChartTheme } from './types.ts';

export const testTheme: ChartTheme = {
    mode: 'light',
    categorical: ['#c01', '#c02', '#c03', '#c04', '#c05', '#c06', '#c07', '#c08'],
    other: '#888',
    seriesCap: { adjacent: 8, allPairs: 3 },
    sequential: ['#eef', '#99f', '#00f'],
    diverging: { negative: ['#f00', '#f88'], midpoint: '#ddd', positive: ['#88f', '#00f'] },
    surface: '#fff',
    raised: '#fff',
    ink: '#111',
    ink2: '#444',
    ink3: '#666',
    grid: '#eee',
    axis: '#ccc',
    rule: '#ddd',
    radius: 7,
    font: 'sans-serif',
    monoFont: 'monospace',
    fontSize: { xs: 11, sm: 12, md: 13 },
    shadow: 'none',
    motion: { easeOut: 'cubic-bezier(0.2, 0.8, 0.4, 1)', fast: 150 },
};
