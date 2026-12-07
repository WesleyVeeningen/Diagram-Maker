// Axis scales: maps a value to 0..1 along a pane, and picks ticks that fit the pane.

import { scaleLinear, scaleUtc } from 'd3-scale';
import type { Scalar } from '../spec/index.ts';
import { parseTime, tickFormatter } from './format.ts';
import type { Axis, FieldInfo, MeasureText } from './types.ts';

export interface Tick {
    norm: number;
    label: string;
}

export interface AxisScale {
    axis: Axis;
    title: string;
    time: boolean;
    /** 0 at the low end of the domain, 1 at the high end. NaN when `v` isn't on the axis. */
    norm(v: Scalar): number;
    /** Where zero sits, clamped into the domain. The baseline for bars and areas. */
    zero: number;
    /** The domain after rounding to ticks. Time axes count ms since the epoch. */
    domain: [number, number];
    ticks: Tick[];
}

/** Minimum px between ticks. Vertical labels are one line high; horizontal ones are wide. */
const SPACING = { x: 80, y: 40 };

/**
 * Builds the scale for one axis drawn `length` px long. The tick count comes from the
 * length, and a quantitative domain is rounded out to those ticks (`nice`), so the
 * gridlines end on round numbers.
 */
export function axisScale(
    axis: Axis,
    info: FieldInfo | undefined,
    length: number,
    measure: MeasureText,
    tickFont: string,
): AxisScale {
    const title = info?.label ?? axis.field;
    const time = typeof axis.domain[0] === 'string';
    let count = Math.max(2, Math.floor(length / SPACING[axis.orientation]));

    if (time) {
        const lo = parseTime(axis.domain[0]);
        let hi = parseTime(axis.domain[1]);
        if (!(hi > lo)) hi = lo + 86_400_000;
        const s = scaleUtc().domain([lo, hi]).range([0, 1]);
        const make = (n: number): Tick[] => {
            const fmt = s.tickFormat(n);
            return s.ticks(n).map((d) => ({ norm: s(d), label: fmt(d) }));
        };
        let ticks = make(count);
        while (axis.orientation === 'x' && count > 2 && overlaps(ticks, length, measure, tickFont))
            ticks = make(--count);
        return {
            axis,
            title,
            time,
            norm: (v) => s(parseTime(v)),
            zero: 0,
            domain: [lo, hi],
            ticks,
        };
    }

    let [lo, hi] = axis.domain as [number, number];
    if (lo === hi) {
        lo = Math.min(0, lo);
        hi = hi === 0 ? 1 : Math.max(0, hi);
    }
    const make = (n: number) => {
        const s = scaleLinear().domain([lo, hi]).range([0, 1]).nice(n);
        // A date part has no values between its whole numbers: no tick at 2023.5
        const values = s.ticks(n).filter((v) => info?.format !== 'integer' || Number.isInteger(v));
        const [a, b] = s.domain();
        const fmt = tickFormatter(Math.max(Math.abs(a), Math.abs(b)), info?.format);
        return { s, ticks: values.map((v) => ({ norm: s(v), label: fmt(v) })) };
    };
    let built = make(count);
    while (
        axis.orientation === 'x' &&
        count > 2 &&
        overlaps(built.ticks, length, measure, tickFont)
    )
        built = make(--count);
    const { s, ticks } = built;
    const [a, b] = s.domain();
    return {
        axis,
        title,
        time,
        norm: (v) => (typeof v === 'number' ? s(v) : NaN),
        zero: a > 0 ? 0 : b < 0 ? 1 : s(0),
        domain: [a, b],
        ticks,
    };
}

function overlaps(ticks: Tick[], length: number, measure: MeasureText, font: string): boolean {
    for (let i = 1; i < ticks.length; i++) {
        const gap = (ticks[i].norm - ticks[i - 1].norm) * length;
        const need = (measure(ticks[i].label, font) + measure(ticks[i - 1].label, font)) / 2;
        if (need + 8 > gap) return true;
    }
    return false;
}
