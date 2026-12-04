// A forecast item on the view (filters-analytics.md §4.7, step 8 of the order of
// operations): each series of marks along a continuous date across is fitted with
// exponential smoothing and continued with estimate marks past its last period.
//
// The estimates are new rows in the renderer input, so they draw, hover and select like
// any mark. Each row carries `$forecast` ("Actual" or "Estimate"), which goes on Color when
// Color is free; the date axis grows to the last estimate and the value axis to the
// prediction interval.
import type { PaneLayout as CompiledLayout, QueryPlan } from '../../../compiler/index.ts';
import type { AnalyticsItem, DateTrunc, Scalar, Sheet } from '../../../spec/index.ts';
import type { RenderInput } from '../../compiled.ts';
import { formatValue } from '../../format.ts';
import type { Axis, Row } from '../../types.ts';
import { TOTAL_COLUMN } from '../totals.ts';
import {
    candidates,
    forecastEts,
    modelCode,
    modelName,
    selectModel,
    unfit,
    MIN_VALUES,
    type EtsModel,
} from './ets.ts';
import { addPeriods, detectSeason, formatLike, periodsBetween, seasonOfLevel } from './periods.ts';

export type ForecastItem = Extract<AnalyticsItem, { kind: 'forecast' }>;

export const FORECAST_COLUMN = '$forecast';
export const FORECAST_LOW_COLUMN = '$forecast_low';
export const FORECAST_HIGH_COLUMN = '$forecast_high';
export const ACTUAL = 'Actual';
export const ESTIMATE = 'Estimate';
export const FORECAST_CAPTION = 'Forecast indicator';

// Longest forecast drawn, whatever the length asks for
const MAX_STEPS = 1000;

export interface ForecastPoint {
    // Row index of the estimate mark
    row: number;
    // Time in ms since the epoch (dates) or the number on the axis
    at: number;
    value: number;
    low: number | null;
    high: number | null;
    // The interval written in the value's format, like "1,204 – 2,310"
    interval: string | null;
}

export interface ForecastGroup {
    item: ForecastItem;
    pane: number;
    timeAxis: Axis;
    valueAxis: Axis;
    time: boolean;
    // The series' color and detail members, written out; empty for a single series
    series: string;
    model: {
        code: string;
        name: string;
        // Season length the axis offers (1: none)
        period: number;
        // Every model tried with its AIC, or why it couldn't be fitted
        tried: { code: string; aic: number | null; reason?: string }[];
    };
    smoothing: { alpha: number; beta: number; gamma: number };
    quality: { aic: number; rmse: number; mae: number; mape: number | null; n: number };
    // The last value the model saw, where the estimates start from
    last: { at: number; value: number };
    points: ForecastPoint[];
    // 0.95 and so on; null without an interval
    level: number | null;
    // Periods filled in between values (missing or null), and how
    filled: number;
    ignored: number;
}

export interface ForecastInput {
    sheet: Sheet;
    input: RenderInput;
    compiled: { paneLayout: CompiledLayout; plan: QueryPlan };
}

export interface ForecastOutcome {
    input: RenderInput;
    groups: ForecastGroup[];
    warnings: string[];
}

// How the axis moves from one period to the next
type Step =
    | { kind: 'date'; level: DateTrunc; like: string }
    | { kind: 'number'; size: number; integer: boolean };

function stepOf(axis: Axis, plan: QueryPlan, rows: readonly Row[]): Step | string {
    const column = plan.columns.find((c) => c.name === axis.field);
    if (typeof axis.domain[0] === 'string') {
        if (column?.date?.mode !== 'trunc')
            return 'needs the date cut to a level, like MONTH (a date value)';
        const like = rows.find((r) => typeof r[axis.field] === 'string')?.[axis.field];
        return { kind: 'date', level: column.date.level, like: String(like ?? axis.domain[0]) };
    }
    if (column?.role !== 'dimension') return 'needs a continuous date or a number dimension across';
    // The smallest gap between neighbours is one period
    const values = [...new Set(rows.map((r) => r[axis.field]).filter((v) => typeof v === 'number'))]
        .map(Number)
        .sort((a, b) => a - b);
    let size = Infinity;
    for (let i = 1; i < values.length; i++) size = Math.min(size, values[i] - values[i - 1]);
    if (!Number.isFinite(size) || size <= 0) return 'needs more than one value across';
    return { kind: 'number', size, integer: values.every(Number.isInteger) };
}

const at = (step: Step, value: Scalar | undefined): number =>
    step.kind === 'date'
        ? typeof value === 'string'
            ? Date.parse(value)
            : NaN
        : typeof value === 'number'
          ? value
          : NaN;

const next = (step: Step, from: number, n: number): number =>
    step.kind === 'date' ? addPeriods(from, step.level, n) : from + n * step.size;

const between = (step: Step, a: number, b: number): number =>
    step.kind === 'date' ? periodsBetween(a, b, step.level) : Math.round((b - a) / step.size);

const written = (step: Step, ms: number): Scalar =>
    step.kind === 'date' ? formatLike(step.like, ms) : ms;

export function withForecast(options: ForecastInput): ForecastOutcome {
    const { sheet, input, compiled } = options;
    const item = sheet.analytics.find((a): a is ForecastItem => a.kind === 'forecast');
    if (!item) return { input, groups: [], warnings: [] };
    const warnings: string[] = [];
    if (sheet.analytics.filter((a) => a.kind === 'forecast').length > 1)
        warnings.push('Only the first forecast is drawn');
    const { layout, encoding } = input;
    const plan = compiled.plan;
    const say = (why: string) => {
        warnings.push(`The forecast ${why}`);
        return { input, groups: [], warnings };
    };

    const panes = layout.panes
        .map((pane, index) => ({
            pane,
            index,
            x: layout.axes.find((a) => a.id === pane.xAxis),
            y: layout.axes.find((a) => a.id === pane.yAxis),
        }))
        .filter((p) => p.x && p.y && typeof p.y.domain[0] === 'number');
    if (panes.length === 0) return say('needs a continuous date across and a measure up');

    const step = stepOf(panes[0].x!, plan, input.rows);
    if (typeof step === 'string') return say(step);

    const measureColumns = new Set(
        plan.columns.filter((c) => c.role === 'measure').map((c) => c.name),
    );
    const seriesFields = [
        ...(encoding.color?.type === 'discrete' ? [encoding.color.field] : []),
        ...(encoding.detail ?? []),
    ];

    const rows: Row[] = input.rows.map((row) =>
        row[TOTAL_COLUMN] ? row : { ...row, [FORECAST_COLUMN]: ACTUAL },
    );
    const groups: ForecastGroup[] = [];
    const hidden = new Set<number>();
    const added = new Map<number, number[]>();
    const reasons = new Set<string>();

    for (const { pane, index, x, y } of panes) {
        const timeAxis = x!;
        const valueAxis = y!;
        // Marks per series, each in time order
        const series = new Map<string, number[]>();
        for (const mark of pane.marks) {
            const row = rows[mark];
            if (row[TOTAL_COLUMN] || !Number.isFinite(at(step, row[timeAxis.field]))) continue;
            const key = JSON.stringify(seriesFields.map((f) => row[f] ?? null));
            const list = series.get(key);
            if (list) list.push(mark);
            else series.set(key, [mark]);
        }

        for (const marks of series.values()) {
            marks.sort(
                (a, b) => at(step, rows[a][timeAxis.field]) - at(step, rows[b][timeAxis.field]),
            );
            // One value per period from the first to the last; gaps and nulls are filled
            const first = at(step, rows[marks[0]][timeAxis.field]);
            const lastAt = at(step, rows[marks[marks.length - 1]][timeAxis.field]);
            const length = between(step, first, lastAt) + 1;
            if (length > 100_000) {
                reasons.add('has too many periods to fit');
                continue;
            }
            const grid: (number | null)[] = new Array(length).fill(null);
            const markAt: number[] = new Array(length).fill(-1);
            for (const mark of marks) {
                const position = between(step, first, at(step, rows[mark][timeAxis.field]));
                const value = rows[mark][valueAxis.field];
                if (position < 0 || position >= length) continue;
                markAt[position] = mark;
                if (typeof value === 'number' && Number.isFinite(value))
                    grid[position] = (grid[position] ?? 0) + value;
            }
            // Ignore the last N periods: out of the model and off the view
            const ignored = Math.min(item.ignoreLast, length);
            for (let i = length - ignored; i < length; i++)
                if (markAt[i] >= 0) hidden.add(markAt[i]);
            const kept = grid.slice(0, length - ignored);
            const filled = fill(kept, item.fillMissingWithZero);
            const values = filled.values;
            if (values.length < MIN_VALUES) {
                reasons.add(
                    `needs at least ${MIN_VALUES} periods of data; a series here has ${values.length}`,
                );
                continue;
            }

            const levelSeason = step.kind === 'date' ? seasonOfLevel[step.level] : 1;
            const period = levelSeason >= 2 ? levelSeason : detectSeason(values);
            let models: EtsModel[];
            if (item.model.mode === 'custom') {
                const model: EtsModel = {
                    trend: item.model.trend,
                    season: item.model.season,
                    period: item.model.season === 'none' ? 1 : period,
                };
                const why = unfit(values, model);
                if (why) {
                    reasons.add(`model ${modelName(model).toLowerCase()} ${why}`);
                    continue;
                }
                models = [model];
            } else {
                models = candidates(period, item.model.mode === 'auto');
            }
            const { best, tried } = selectModel(values, models);
            if (!best) {
                reasons.add('could not fit a model to this data');
                continue;
            }

            // Where the model's data ends, and how far past it to go
            const lastUsed = next(step, first, values.length - 1);
            let steps: number;
            if (item.length.mode === 'exact') steps = ignored + item.length.periods;
            else if (item.length.mode === 'until') {
                const until =
                    step.kind === 'date' ? Date.parse(item.length.date) : Number(item.length.date);
                steps = Number.isFinite(until) ? between(step, lastUsed, until) : 0;
                if (steps < 1) {
                    reasons.add(`end date ${item.length.date} is not after the data`);
                    continue;
                }
            } else steps = ignored + (period >= 2 ? period : 5);
            steps = Math.min(steps, MAX_STEPS);

            const template = rows[marks[marks.length - 1]];
            const format = encoding.fields?.[valueAxis.field]?.format;
            const estimates = forecastEts(best, steps, item.predictionInterval);
            const points: ForecastPoint[] = estimates.map((estimate, h) => {
                const when = next(step, lastUsed, h + 1);
                const row: Record<string, Scalar> = {};
                for (const [column, value] of Object.entries(template))
                    row[column] = measureColumns.has(column) ? null : value;
                row[timeAxis.field] = written(step, when);
                row[valueAxis.field] = estimate.value;
                row[FORECAST_COLUMN] = ESTIMATE;
                row[FORECAST_LOW_COLUMN] = estimate.low;
                row[FORECAST_HIGH_COLUMN] = estimate.high;
                rows.push(row);
                return {
                    row: rows.length - 1,
                    at: when,
                    value: estimate.value,
                    low: estimate.low,
                    high: estimate.high,
                    interval:
                        estimate.low === null || estimate.high === null
                            ? null
                            : `${formatValue(estimate.low, format)} – ${formatValue(estimate.high, format)}`,
                };
            });
            added.set(index, [...(added.get(index) ?? []), ...points.map((p) => p.row)]);

            const names = seriesFields
                .map((f) => template[f])
                .filter((v) => v !== null && v !== undefined)
                .map(String);
            groups.push({
                item,
                pane: index,
                timeAxis,
                valueAxis,
                time: step.kind === 'date',
                series: names.join(' · '),
                model: {
                    code: modelCode(best.model),
                    name: modelName(best.model),
                    period,
                    tried: tried.map((c) => ({
                        code: modelCode(c.model),
                        aic: c.fit?.aic ?? null,
                        ...(c.reason ? { reason: c.reason } : {}),
                    })),
                },
                smoothing: best.smoothing,
                quality: {
                    aic: best.aic,
                    rmse: best.rmse,
                    mae: best.mae,
                    mape: best.mape,
                    n: best.n,
                },
                last: { at: lastUsed, value: values[values.length - 1] },
                points,
                level: item.predictionInterval,
                filled: filled.count,
                ignored,
            });
        }
    }
    for (const reason of reasons) warnings.push(`The forecast ${reason}`);
    if (groups.length === 0) return { input, groups, warnings };

    // Panes: estimates join the marks, ignored periods leave
    const panesOut = layout.panes.map((pane, index) => {
        const extra = added.get(index) ?? [];
        if (extra.length === 0 && hidden.size === 0) return pane;
        const marks = [...pane.marks].filter((m) => !hidden.has(m));
        return { ...pane, marks: Uint32Array.from([...marks, ...extra]) };
    });

    // Axes: the date runs to the last estimate, the value covers every estimate and interval
    const timeEnd = new Map<string, number>();
    const valueExtent = new Map<string, [number, number]>();
    for (const group of groups) {
        const end = group.points[group.points.length - 1].at;
        timeEnd.set(group.timeAxis.id, Math.max(timeEnd.get(group.timeAxis.id) ?? -Infinity, end));
        const extent = valueExtent.get(group.valueAxis.id) ?? [Infinity, -Infinity];
        for (const p of group.points)
            for (const v of [p.value, p.low, p.high])
                if (v !== null && Number.isFinite(v)) {
                    extent[0] = Math.min(extent[0], v);
                    extent[1] = Math.max(extent[1], v);
                }
        valueExtent.set(group.valueAxis.id, extent);
    }
    const axes = layout.axes.map((axis) => {
        const end = timeEnd.get(axis.id);
        if (end !== undefined) {
            if (step.kind === 'date') {
                const [low, high] = axis.domain as [string, string];
                return Date.parse(high) >= end
                    ? axis
                    : { ...axis, domain: [low, formatLike(step.like, end)] as [string, string] };
            }
            const [low, high] = axis.domain as [number, number];
            return { ...axis, domain: [low, Math.max(high, end)] as [number, number] };
        }
        const extent = valueExtent.get(axis.id);
        if (extent && typeof axis.domain[0] === 'number' && extent[0] <= extent[1]) {
            const [low, high] = axis.domain as [number, number];
            return {
                ...axis,
                domain: [Math.min(low, extent[0]), Math.max(high, extent[1])] as [number, number],
            };
        }
        return axis;
    });

    // Color shows Actual and Estimate when it is free; otherwise the tooltip says which
    const fields = {
        ...encoding.fields,
        [FORECAST_COLUMN]: { label: FORECAST_CAPTION },
    };
    const nextEncoding = encoding.color
        ? {
              ...encoding,
              tooltip: [...(encoding.tooltip ?? []), FORECAST_COLUMN],
              fields,
          }
        : {
              ...encoding,
              color: {
                  field: FORECAST_COLUMN,
                  type: 'discrete' as const,
                  domain: [ACTUAL, ESTIMATE],
              },
              fields,
          };
    return {
        input: {
            layout: { ...layout, panes: panesOut, axes },
            rows,
            encoding: nextEncoding,
        },
        groups,
        warnings,
    };
}

// Missing periods: zeros when asked, otherwise a straight line between the neighbours
// (the first and last values carry to the ends)
function fill(
    grid: readonly (number | null)[],
    zeros: boolean,
): { values: number[]; count: number } {
    let count = 0;
    const known = grid.map((v, i) => ({ v, i })).filter((p) => p.v !== null);
    if (known.length === 0) return { values: [], count: 0 };
    const values = grid.map((v, i) => {
        if (v !== null) return v;
        count++;
        if (zeros) return 0;
        const after = known.find((p) => p.i > i);
        const before = [...known].reverse().find((p) => p.i < i);
        if (!before) return after!.v!;
        if (!after) return before.v!;
        const t = (i - before.i) / (after.i - before.i);
        return before.v! + t * (after.v! - before.v!);
    });
    return { values, count };
}
