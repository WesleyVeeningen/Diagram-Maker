// Box plots (filters-analytics.md §4.4): quartiles of the marks in each scope group, with
// whiskers to the furthest mark within 1.5 × IQR of the box, or to the data's extent.
// Quartiles interpolate between ranks, like quantile_cont and the reference lines.
import type { AnalyticsItem } from '../../../spec/index.ts';
import type { Axis, TooltipRow } from '../../types.ts';
import { quantileSorted, sorted } from '../stats.ts';

export type BoxPlotItem = Extract<AnalyticsItem, { kind: 'boxPlot' }>;

export interface BoxStats {
    q1: number;
    median: number;
    q3: number;
    // Whisker ends: values of real marks
    low: number;
    high: number;
}

export function boxStats(values: readonly number[], whiskers: 'iqr' | 'extent'): BoxStats | null {
    if (values.length === 0) return null;
    const ascending = sorted(values);
    const q1 = quantileSorted(ascending, 0.25);
    const median = quantileSorted(ascending, 0.5);
    const q3 = quantileSorted(ascending, 0.75);
    if (whiskers === 'extent')
        return { q1, median, q3, low: ascending[0], high: ascending[ascending.length - 1] };
    const reach = 1.5 * (q3 - q1);
    const low = ascending.find((v) => v >= q1 - reach) ?? q1;
    const high = [...ascending].reverse().find((v) => v <= q3 + reach) ?? q3;
    return { q1, median, q3, low: Math.min(low, q1), high: Math.max(high, q3) };
}

export interface BoxGroup {
    item: BoxPlotItem;
    axis: Axis;
    panes: number[];
    // Cell scope: the marks whose extent the box sits in
    cell?: number[];
    // Row indices of the marks it summarises, and those outside the whiskers
    marks: number[];
    outliers: number[];
    stats: BoxStats;
    tooltip: { title: string; rows: TooltipRow[] };
}

// One box per scope group; marks are row indices and value reads a mark's number
export function boxGroup(
    item: BoxPlotItem,
    axis: Axis,
    group: { panes: number[]; marks: number[]; cell?: number[] },
    value: (mark: number) => number | null,
    format: (value: number) => string,
    measure: string,
): BoxGroup | null {
    const marks = group.marks.filter((m) => value(m) !== null);
    const stats = boxStats(
        marks.map((m) => value(m)!),
        item.whiskers,
    );
    if (!stats) return null;
    const outliers = marks.filter((m) => value(m)! < stats.low || value(m)! > stats.high);
    return {
        item,
        axis,
        panes: group.panes,
        ...(group.cell ? { cell: group.cell } : {}),
        marks,
        outliers,
        stats,
        tooltip: {
            title: `Box plot of ${measure}`,
            rows: [
                {
                    label: item.whiskers === 'iqr' ? 'Upper whisker' : 'Maximum',
                    value: format(stats.high),
                },
                { label: 'Upper quartile', value: format(stats.q3) },
                { label: 'Median', value: format(stats.median) },
                { label: 'Lower quartile', value: format(stats.q1) },
                {
                    label: item.whiskers === 'iqr' ? 'Lower whisker' : 'Minimum',
                    value: format(stats.low),
                },
            ],
        },
    };
}
