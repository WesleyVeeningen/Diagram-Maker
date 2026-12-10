// Colour, size and shape scales for the Marks card encodings.

import { extent } from 'd3-array';
import { scaleLinear } from 'd3-scale';
import { compareText } from '../compiler/assemble.ts';
import type { Scalar } from '../spec/index.ts';
import { formatValue } from './format.ts';
import type {
    ChartTheme,
    ColorEncoding,
    FieldInfo,
    RenderMarkType,
    Row,
    SceneLegend,
    SymbolName,
} from './types.ts';

export interface ColorScale {
    color(row: Row): string;
    legend?: SceneLegend;
}

/** Bars, lines and areas only put neighbours side by side; the rest put any two together. */
export function pairingFor(markType: RenderMarkType): 'adjacent' | 'allPairs' {
    return markType === 'bar' || markType === 'line' || markType === 'area'
        ? 'adjacent'
        : 'allPairs';
}

function cmp(a: Scalar, b: Scalar): number {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    // Code-point order, not localeCompare: that follows the machine's locale
    return compareText(String(a), String(b));
}

export function discreteDomain(rows: readonly Row[], field: string, given?: Scalar[]): Scalar[] {
    if (given) return given;
    const seen = new Set<Scalar>();
    for (const r of rows) seen.add(r[field] ?? null);
    return [...seen].sort(cmp);
}

/**
 * Discrete colour follows the entity: slots go to domain members in order, never cycled,
 * and past the cap everything else folds into "Other" (docs/design.md, tokens.ts).
 */
export function colorScale(
    enc: ColorEncoding | undefined,
    rows: readonly Row[],
    markType: RenderMarkType,
    theme: ChartTheme,
    info: FieldInfo | undefined,
): ColorScale {
    const fallback = theme.categorical[0];
    if (!enc) return { color: () => fallback };
    const title = info?.label ?? enc.field;

    if (enc.type === 'discrete') {
        const domain = discreteDomain(rows, enc.field, enc.domain);
        const cap = theme.seriesCap[pairingFor(markType)];
        const folds = domain.length > cap;
        const slots = folds ? cap - 1 : domain.length;
        const byValue = new Map<Scalar, string>();
        domain.forEach((v, i) => byValue.set(v, i < slots ? theme.categorical[i] : theme.other));
        const entries = domain.slice(0, slots).map((v) => ({
            label: formatValue(v, info?.format),
            color: byValue.get(v)!,
            value: v,
        }));
        if (folds) entries.push({ label: 'Other', color: theme.other, value: null });
        return {
            color: (row) => byValue.get(row[enc.field] ?? null) ?? theme.other,
            legend: { title, kind: 'categorical', entries },
        };
    }

    const values = rows.map((r) => r[enc.field]).filter((v) => typeof v === 'number');
    const [lo = 0, hi = 1] = extent(values);
    const diverging = enc.scheme ? enc.scheme === 'diverging' : lo < 0 && hi > 0;
    let scale: (n: number) => string;
    let legend: SceneLegend;
    if (diverging) {
        const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
        const { negative, midpoint, positive } = theme.diverging;
        const stops = [...negative, midpoint, ...positive];
        const n = negative.length;
        const domain = stops.map((_, i) => (i < n ? -m * (1 - i / n) : (m * (i - n)) / n));
        scale = scaleLinear<string>().domain(domain).range(stops).clamp(true);
        legend = {
            title,
            kind: 'diverging',
            stops,
            entries: [-m, 0, m].map((v) => ({
                label: formatValue(v, info?.format),
                color: scale(v),
                value: v,
            })),
        };
    } else {
        const ramp =
            theme.mode === 'dark' ? [...theme.sequential].reverse() : [...theme.sequential];
        const span = hi - lo || 1;
        const domain = ramp.map((_, i) => lo + (span * i) / (ramp.length - 1));
        scale = scaleLinear<string>().domain(domain).range(ramp).clamp(true);
        legend = {
            title,
            kind: 'sequential',
            stops: ramp,
            entries: [lo, hi].map((v) => ({
                label: formatValue(v, info?.format),
                color: scale(v),
                value: v,
            })),
        };
    }
    return {
        color: (row) => {
            const v = row[enc.field];
            return typeof v === 'number' ? scale(v) : theme.other;
        },
        legend,
    };
}

/** Our own glyph order. Filled shapes first; the open ones read as lighter. */
export const SYMBOLS: readonly SymbolName[] = [
    'circle',
    'square',
    'triangle',
    'diamond',
    'cross',
    'times',
    'star',
    'wye',
];

export function shapeScale(
    enc: { field: string; domain?: Scalar[] } | undefined,
    rows: readonly Row[],
): { shape(row: Row): SymbolName; domain: Scalar[] } {
    if (!enc) return { shape: () => 'circle', domain: [] };
    const domain = discreteDomain(rows, enc.field, enc.domain);
    const index = new Map(domain.map((v, i) => [v, i]));
    return {
        // Past eight members the glyphs repeat; the legend still tells them apart.
        shape: (row) => SYMBOLS[(index.get(row[enc.field] ?? null) ?? 0) % SYMBOLS.length],
        domain,
    };
}

/**
 * Mark area in px². Continuous: area-proportional, so a value twice as big looks twice as
 * big. Discrete: ordered sizes, one step per member from the smallest to the largest.
 */
export function sizeScale(
    enc: { field: string; type?: 'discrete' | 'continuous'; domain?: Scalar[] } | undefined,
    rows: readonly Row[],
    range: [number, number],
    fallback: number,
): (row: Row) => number {
    if (!enc) return () => fallback;
    if (enc.type === 'discrete') {
        const domain = discreteDomain(rows, enc.field, enc.domain);
        const step = domain.length > 1 ? (range[1] - range[0]) / (domain.length - 1) : 0;
        const byValue = new Map(domain.map((v, i) => [v, range[0] + step * i]));
        // One member alone sits in the middle of the range, not at its smallest
        const single = (range[0] + range[1]) / 2;
        return (row) =>
            domain.length === 1 ? single : (byValue.get(row[enc.field] ?? null) ?? fallback);
    }
    let hi = 0;
    for (const r of rows) {
        const v = r[enc.field];
        if (typeof v === 'number' && Math.abs(v) > hi) hi = Math.abs(v);
    }
    hi ||= 1;
    const s = scaleLinear().domain([0, hi]).range(range).clamp(true);
    return (row) => {
        const v = row[enc.field];
        return typeof v === 'number' ? s(Math.abs(v)) : fallback;
    };
}
