// Value formatting and text measurement. Pure: no DOM.

import { format as d3Format } from 'd3-format';
import { utcFormat } from 'd3-time-format';
import type { Scalar } from '../spec/index.ts';
import type { FontSpec, MeasureText, ValueFormat } from './types.ts';

const full = d3Format(',.2~f');
const whole = d3Format(',.0f');
// No grouping: a year reads 2023. A fraction (a tick between years) keeps its decimals.
const plain = d3Format('~f');
const pct = d3Format('.1~%');
const si = d3Format('.3~s');
const ymd = utcFormat('%b %-d, %Y');
const month = utcFormat('%b %Y');
const year = utcFormat('%Y');

/** "12.5k" style, with B for billions rather than SI's G. */
export function compact(n: number): string {
    if (Math.abs(n) < 1000) return full(n);
    return si(n).replace('G', 'B');
}

export function parseTime(v: Scalar): number {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return Date.parse(v);
    return NaN;
}

/** Full-precision text for a tooltip, a label or a header. */
export function formatValue(v: Scalar, fmt?: ValueFormat): string {
    if (v === null) return 'Null';
    if (typeof v === 'boolean') return v ? 'True' : 'False';
    if (fmt === 'date' || fmt === 'month' || fmt === 'year') {
        const t = parseTime(v);
        if (Number.isNaN(t)) return String(v);
        return (fmt === 'date' ? ymd : fmt === 'month' ? month : year)(new Date(t));
    }
    if (typeof fmt === 'object' && 'time' in fmt) {
        const t = parseTime(v);
        return Number.isNaN(t) ? String(v) : utcFormat(fmt.time)(new Date(t));
    }
    if (typeof v === 'string') return v;
    if (!Number.isFinite(v)) return String(v);
    if (fmt === undefined || fmt === 'number') return full(v);
    if (fmt === 'integer') return plain(v);
    if (fmt === 'compact') return compact(v);
    if (fmt === 'currency') return (v < 0 ? '-$' : '$') + whole(Math.abs(v));
    if (fmt === 'percent') return pct(v);
    return d3Format(fmt.d3)(v);
}

/**
 * Tick labels: compact once the axis reaches 10,000 (dataviz rule), in full below it.
 * One style per axis, so the decision takes the axis maximum.
 */
export function tickFormatter(maxAbs: number, fmt?: ValueFormat): (n: number) => string {
    if (fmt === 'percent') return (n) => pct(n);
    if (fmt === 'integer') return plain;
    if (fmt !== undefined && typeof fmt === 'object' && 'd3' in fmt) return d3Format(fmt.d3);
    const big = maxAbs >= 10_000;
    const base = big ? (n: number) => si(n).replace('G', 'B') : (n: number) => full(n);
    if (fmt === 'currency') return (n) => (n < 0 ? '-$' : '$') + base(Math.abs(n));
    return base;
}

export function cssFont(font: FontSpec, sans: string, mono: string): string {
    return `${font.weight} ${font.size}px ${font.family === 'mono' ? mono : sans}`;
}

// Advance widths for IBM Plex Sans in em, by character class. Close enough to lay out
// headers and gutters when no canvas is around (unit tests, workers); the browser passes
// real metrics through `measureText`.
const NARROW = new Set("iljI.,:;'!|()[]{} ftr".split(''));
const WIDE = new Set('mwMW@%'.split(''));

export const approxMeasure: MeasureText = (text, font) => {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
    const mono = font.includes('Mono');
    let em = 0;
    for (const ch of text) {
        if (mono) em += 0.6;
        else if (ch >= '0' && ch <= '9') em += 0.6;
        else if (NARROW.has(ch)) em += 0.3;
        else if (WIDE.has(ch)) em += 0.85;
        else if (ch >= 'A' && ch <= 'Z') em += 0.65;
        else em += 0.53;
    }
    return em * size;
};

/** Shortens `text` with an ellipsis until it fits `maxWidth`. */
export function fitText(
    text: string,
    maxWidth: number,
    font: string,
    measure: MeasureText,
): string {
    if (measure(text, font) <= maxWidth) return text;
    if (maxWidth <= measure('…', font)) return '';
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (measure(text.slice(0, mid) + '…', font) <= maxWidth) lo = mid;
        else hi = mid - 1;
    }
    return lo === 0 ? '' : text.slice(0, lo).trimEnd() + '…';
}
