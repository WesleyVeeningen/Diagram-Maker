// What each analytics item shows, in data units: step 10 of the order of operations, on the
// marks left after table calc filters (filters-analytics.md §1, §4). Pure; drawing is
// draw.ts. Totals and other total rows never count as marks here.
//
// Scope (§4.4): Table is one value over every pane on the item's axis, drawn across all of
// them. Pane is one value per pane. Cell is one value per position along the pane's other
// axis (one bar's stack, say), or the whole pane when that axis is discrete.
import type { PaneLayout as CompiledLayout, QueryPlan } from '../../compiler/index.ts';
import type {
    AnalyticsItem,
    AnalyticsValue,
    Id,
    Parameter,
    Pill,
    Scalar,
    Sheet,
} from '../../spec/index.ts';
import type { RenderInput } from '../compiled.ts';
import { formatValue } from '../format.ts';
import { flattenHeaders } from '../headers.ts';
import type { Axis, Row, TooltipRow } from '../types.ts';
import { boxGroup, noModels, type BoxGroup, type ModelsResult } from './forecast/index.ts';
import { fitTrend, type TrendFit } from './regression.ts';
import {
    max,
    mean,
    median,
    medianInterval,
    meanInterval,
    min,
    quantileSorted,
    sorted,
    stddev,
    sum,
} from './stats.ts';
import { TOTAL_COLUMN, totalsStep } from './totals.ts';

const GROUPING_COLUMN = '$grouping';
const DAY = 86_400_000;

export type Computation = Extract<AnalyticsValue, { source: 'measure' }>['computation'];

export const computationLabels: Record<Computation, string> = {
    total: 'Total',
    sum: 'Sum',
    min: 'Minimum',
    max: 'Maximum',
    avg: 'Average',
    median: 'Median',
};

export interface RefLine {
    value: number;
    // The label drawn on the line, if the item asks for one
    text?: string;
}

export interface RefFill {
    from: number;
    to: number;
    // 0..1: how strong the shade is relative to the item's darkest region
    shade: number;
}

export interface ReferenceGroup {
    type: 'reference';
    item: AnalyticsItem & { kind: 'referenceLine' | 'referenceBand' | 'distributionBand' };
    axis: Axis;
    // Panes it is drawn in. Table scope: every pane on the axis.
    panes: number[];
    // Cell scope: the marks (row indices) whose extent the lines span
    cell?: number[];
    lines: RefLine[];
    fills: RefFill[];
    values: number[];
    tooltip: { title: string; rows: TooltipRow[] };
}

export interface TrendGroup {
    type: 'trend';
    item: AnalyticsItem & { kind: 'trendLine' };
    pane: number;
    xAxis: Axis;
    yAxis: Axis;
    // Row indices fitted. Their mark colour colours the line when there is one per colour.
    marks: number[];
    perColor: boolean;
    // x is a time axis: the fit is in days since 1970-01-01
    time: boolean;
    fit: TrendFit;
    tooltip: { title: string; rows: TooltipRow[] };
}

export type AnalyticsGroup = ReferenceGroup | TrendGroup;

export interface AnalyticsResult {
    groups: AnalyticsGroup[];
    // Items that can't be drawn on this view, and why
    warnings: string[];
    // Forecasts, clusters and box plots (#34, src/render/analytics/forecast)
    models?: ModelsResult;
}

export interface AnalyticsInput {
    sheet: Sheet;
    input: RenderInput;
    compiled: { paneLayout: CompiledLayout; plan: QueryPlan };
    // Rows of the totals query: the Total of a measure for each scope
    totalRows: readonly Row[] | null;
    parameters: Parameter[];
    // A parameter's value as a number for a reference line. render may not import calc, so
    // the editor passes src/calc/params analyticsConstant here; the default reads the value.
    parameterValue?: (parameter: Parameter) => number | null;
}

export function defaultParameterValue(parameter: Parameter): number | null {
    const { value } = parameter;
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return Date.parse(value);
    return null;
}

export function axisPill(sheet: Sheet, pillId: Id): Pill | undefined {
    return [...sheet.rows, ...sheet.columns].find((pill) => pill.id === pillId);
}

// x values as numbers for fitting: dates count days
function xNumber(value: Scalar | undefined, time: boolean): number {
    if (time) return typeof value === 'string' ? Date.parse(value) / DAY : NaN;
    return typeof value === 'number' ? value : NaN;
}

function numbers(rows: readonly Row[], marks: Iterable<number>, column: string): number[] {
    const values: number[] = [];
    for (const index of marks) {
        const value = rows[index][column];
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
    }
    return values;
}

function ordinal(n: number): string {
    const rest = n % 100;
    if (rest >= 11 && rest <= 13) return `${n}th`;
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

const trendNames = {
    linear: 'Linear',
    logarithmic: 'Logarithmic',
    exponential: 'Exponential',
    power: 'Power',
    polynomial: 'Polynomial',
};

export function formatPValue(p: number): string {
    if (!Number.isFinite(p)) return '–';
    if (p < 0.0001) return '< 0.0001';
    return p.toFixed(4);
}

export function computeAnalytics(options: AnalyticsInput): AnalyticsResult {
    const { sheet, input, compiled } = options;
    const { layout, rows, encoding } = input;
    const fields = encoding.fields ?? {};
    const warnings: string[] = [];
    const groups: AnalyticsGroup[] = [];
    const parameterValue = options.parameterValue ?? defaultParameterValue;
    const fmt = (column: string, value: number) => formatValue(value, fields[column]?.format);
    const caption = (column: string) => fields[column]?.label ?? column;
    const isMark = (index: number) => !rows[index][TOTAL_COLUMN];

    const rowHeaders = flattenHeaders(layout.rowHeaders);
    const colHeaders = flattenHeaders(layout.colHeaders);
    // A pane is a total pane when one of its header lines is a total line
    const totalLine = (path: { value: Scalar; label?: string }[] | undefined) =>
        (path ?? []).some((node) => node.value === null && node.label !== undefined);
    const paneIsTotal = layout.panes.map(
        (pane) => totalLine(rowHeaders.leaves[pane.row]) || totalLine(colHeaders.leaves[pane.col]),
    );

    // Totals: rows of the totals query by grouping set
    const step = totalsStep(compiled.plan);
    const dims = step?.dims ?? [];
    const pageColumns = compiled.paneLayout.pages.map((level) => level.column);
    const headerColumns = [
        ...compiled.paneLayout.rows.headers,
        ...compiled.paneLayout.columns.headers,
    ]
        .map((level) => level.column)
        .filter((column) => dims.includes(column));
    const axisColumns = [...compiled.paneLayout.rows.axes, ...compiled.paneLayout.columns.axes]
        .flatMap((slot) => slot.pills.map((pill) => pill.column))
        .filter((column) => dims.includes(column));

    function totalOf(
        scope: 'table' | 'pane' | 'cell',
        column: string,
        marks: number[],
    ): number | null {
        const keep =
            scope === 'table'
                ? pageColumns
                : scope === 'pane'
                  ? [...pageColumns, ...headerColumns]
                  : [...pageColumns, ...headerColumns, ...axisColumns];
        let mask = 0;
        dims.forEach((dim, index) => {
            if (!keep.includes(dim)) mask += 2 ** (dims.length - 1 - index);
        });
        const first = marks.find(isMark);
        if (first === undefined || !options.totalRows) return null;
        const mark = rows[first];
        const found = options.totalRows.find(
            (row) =>
                Number(row[GROUPING_COLUMN] ?? 0) === mask &&
                keep.every(
                    (dim) => !dims.includes(dim) || (row[dim] ?? null) === (mark[dim] ?? null),
                ),
        );
        const value = found?.[column];
        return typeof value === 'number' ? value : null;
    }

    // The column a measure value reads: the axis itself when it is the axis pill's measure
    function valueColumn(value: AnalyticsValue, axis: Axis, pillId: Id): string | null {
        if (value.source !== 'measure') return null;
        const column = compiled.plan.columns.find(
            (c) =>
                c.role === 'measure' &&
                c.field === value.field &&
                (c.aggregation ?? null) === (value.aggregation ?? null),
        );
        if (column?.pills.includes(pillId)) return axis.field;
        if (column) return column.name;
        const pill = axisPill(sheet, pillId);
        return pill?.field === value.field ? axis.field : null;
    }

    function resolve(
        value: AnalyticsValue,
        scope: 'table' | 'pane' | 'cell',
        axis: Axis,
        pillId: Id,
        marks: number[],
    ): { value: number; name: string; values: number[] } | null {
        if (value.source === 'constant')
            return { value: value.value, name: 'Constant', values: [] };
        if (value.source === 'parameter') {
            const parameter = options.parameters.find((p) => p.id === value.parameter);
            const resolved = parameter ? parameterValue(parameter) : null;
            if (!parameter || resolved === null) return null;
            return { value: resolved, name: parameter.name, values: [] };
        }
        const column = valueColumn(value, axis, pillId);
        if (!column) return null;
        const values = numbers(rows, marks.filter(isMark), column);
        const name = computationLabels[value.computation];
        if (value.computation === 'total') {
            // Re-aggregated by the engine; additive measures can fall back to the marks
            const total = totalOf(scope, column, marks);
            if (total !== null) return { value: total, name, values };
            const additive = value.aggregation === 'sum' || value.aggregation === 'count';
            return additive && values.length > 0 ? { value: sum(values), name, values } : null;
        }
        if (values.length === 0) return null;
        const fn = { sum, min, max, avg: mean, median }[value.computation];
        return { value: fn(values), name, values };
    }

    // Scope groups for an item on an axis: pane indices to draw in, and the marks
    function scopeGroups(
        axis: Axis,
        scope: 'table' | 'pane' | 'cell',
    ): { panes: number[]; marks: number[]; cell?: number[] }[] {
        const onAxis = layout.panes
            .map((pane, index) => ({ pane, index }))
            .filter(({ pane }) => (axis.orientation === 'x' ? pane.xAxis : pane.yAxis) === axis.id);
        if (scope === 'table') {
            return [
                {
                    panes: onAxis.map(({ index }) => index),
                    marks: onAxis.flatMap(({ pane }) => [...pane.marks].filter(isMark)),
                },
            ];
        }
        const result: { panes: number[]; marks: number[]; cell?: number[] }[] = [];
        for (const { pane, index } of onAxis) {
            if (paneIsTotal[index]) continue;
            const marks = [...pane.marks].filter(isMark);
            if (marks.length === 0) continue;
            const crossId = axis.orientation === 'x' ? pane.yAxis : pane.xAxis;
            const cross = layout.axes.find((a) => a.id === crossId);
            if (scope === 'pane' || !cross) {
                result.push({ panes: [index], marks });
                continue;
            }
            const cells = new Map<string, number[]>();
            for (const mark of marks) {
                const key = JSON.stringify(rows[mark][cross.field] ?? null);
                const cell = cells.get(key);
                if (cell) cell.push(mark);
                else cells.set(key, [mark]);
            }
            for (const cell of cells.values()) result.push({ panes: [index], marks: cell, cell });
        }
        return result;
    }

    function labelText(
        label: Extract<AnalyticsItem, { kind: 'referenceLine' }>['label'],
        value: string,
        computation: string,
    ): string | undefined {
        if (label.mode === 'none') return undefined;
        if (label.mode === 'value') return value;
        if (label.mode === 'computation') return computation;
        return label.text.replaceAll('<Value>', value).replaceAll('<Computation>', computation);
    }

    function findAxis(pillId: Id): Axis | undefined {
        return layout.axes.find((axis) => axis.id === `x:${pillId}` || axis.id === `y:${pillId}`);
    }

    const boxes: BoxGroup[] = [];
    for (const item of sheet.analytics) {
        // Forecasts and clusters change the marks: forecast/ runs them before and after this
        if (item.kind === 'forecast' || item.kind === 'cluster') continue;

        if (item.kind === 'boxPlot') {
            const axis = findAxis(item.axisPillId);
            if (!axis || typeof axis.domain[0] !== 'number') {
                warnings.push('A box plot’s axis is no longer in the view');
                continue;
            }
            for (const group of scopeGroups(axis, item.scope)) {
                const value = (mark: number) => {
                    const v = rows[mark][axis.field];
                    return typeof v === 'number' && Number.isFinite(v) ? v : null;
                };
                const box = boxGroup(
                    item,
                    axis,
                    group,
                    value,
                    (v) => fmt(axis.field, v),
                    caption(axis.field),
                );
                if (box) boxes.push(box);
            }
            continue;
        }

        if (item.kind === 'trendLine') {
            computeTrend(item);
            continue;
        }

        const axis = findAxis(item.axisPillId);
        if (!axis) {
            warnings.push('A reference line’s axis is no longer in the view');
            continue;
        }
        if (typeof axis.domain[0] !== 'number') {
            warnings.push('Reference lines on a date axis aren’t drawn yet');
            continue;
        }
        const measure = caption(axis.field);

        for (const group of scopeGroups(axis, item.scope)) {
            const base = { type: 'reference' as const, item, axis, panes: group.panes };
            const cell = group.cell ? { cell: group.cell } : {};

            if (item.kind === 'referenceLine') {
                const resolved = resolve(
                    item.value,
                    item.scope,
                    axis,
                    item.axisPillId,
                    group.marks,
                );
                if (!resolved) continue;
                const text = fmt(axis.field, resolved.value);
                const fills: RefFill[] = [];
                const tooltipRows: TooltipRow[] = [{ label: resolved.name, value: text }];
                const confidence =
                    item.value.source === 'measure' &&
                    item.confidence !== undefined &&
                    (item.value.computation === 'avg' || item.value.computation === 'median')
                        ? item.value.computation === 'avg'
                            ? meanInterval(resolved.values, item.confidence)
                            : medianInterval(resolved.values, item.confidence)
                        : null;
                if (confidence && item.confidence !== undefined) {
                    fills.push({ from: confidence[0], to: confidence[1], shade: 1 });
                    tooltipRows.push({
                        label: `${Math.round(item.confidence * 100)}% CI`,
                        value: `${fmt(axis.field, confidence[0])} – ${fmt(axis.field, confidence[1])}`,
                    });
                }
                groups.push({
                    ...base,
                    ...cell,
                    lines: [
                        {
                            value: resolved.value,
                            text: labelText(item.label, text, resolved.name),
                        },
                    ],
                    fills,
                    values: confidence
                        ? [resolved.value, confidence[0], confidence[1]]
                        : [resolved.value],
                    tooltip: {
                        title:
                            item.value.source === 'measure'
                                ? `${resolved.name} of ${measure}`
                                : resolved.name,
                        rows: tooltipRows,
                    },
                });
                continue;
            }

            if (item.kind === 'referenceBand') {
                const from = resolve(item.from, item.scope, axis, item.axisPillId, group.marks);
                const to = resolve(item.to, item.scope, axis, item.axisPillId, group.marks);
                if (!from || !to) continue;
                const low = Math.min(from.value, to.value);
                const high = Math.max(from.value, to.value);
                const value = `${fmt(axis.field, low)} – ${fmt(axis.field, high)}`;
                const computation = `${from.name} to ${to.name}`;
                const text = labelText(item.label, value, computation);
                groups.push({
                    ...base,
                    ...cell,
                    lines: text ? [{ value: high, text }] : [],
                    fills: [{ from: low, to: high, shade: 1 }],
                    values: [low, high],
                    tooltip: {
                        title: `Band of ${measure}`,
                        rows: [
                            { label: from.name, value: fmt(axis.field, from.value) },
                            { label: to.name, value: fmt(axis.field, to.value) },
                        ],
                    },
                });
                continue;
            }

            // Distribution band: cuts computed from the marks of the group
            const { distribution } = item;
            const column = axis.field;
            const values = numbers(rows, group.marks, column);
            if (values.length === 0) continue;
            const ascending = sorted(values);
            const cuts: { value: number; name: string }[] = [];
            if (distribution.type === 'percentages') {
                const of = resolve(distribution.of, item.scope, axis, item.axisPillId, group.marks);
                if (!of) continue;
                for (const p of distribution.values)
                    cuts.push({ value: (p / 100) * of.value, name: `${p}% of ${of.name}` });
            } else if (distribution.type === 'percentiles') {
                for (const p of distribution.values)
                    cuts.push({
                        value: quantileSorted(ascending, p / 100),
                        name: `${ordinal(p)} percentile`,
                    });
            } else if (distribution.type === 'quantiles') {
                for (let i = 1; i < distribution.tiles; i++)
                    cuts.push({
                        value: quantileSorted(ascending, i / distribution.tiles),
                        name: `Quantile ${i} of ${distribution.tiles}`,
                    });
            } else {
                const average = mean(values);
                const sd = stddev(values, distribution.sample);
                if (!Number.isFinite(sd)) continue;
                for (const factor of distribution.factors)
                    cuts.push({
                        value: average + factor * sd,
                        name: `${factor > 0 ? '+' : factor < 0 ? '−' : ''}${Math.abs(factor)} SD`,
                    });
            }
            cuts.sort((a, b) => a.value - b.value);

            // Regions between cuts. Symmetric shades darkest in the middle, like a bell;
            // otherwise each region alternates so neighbours stay apart.
            const fills: RefFill[] = [];
            for (let i = 1; i < cuts.length; i++) {
                const middle = (cuts.length - 2) / 2;
                const distance = Math.abs(i - 1 - middle);
                const shade = item.symmetric ? 1 - distance / (middle + 1) : i % 2 === 1 ? 1 : 0.55;
                fills.push({ from: cuts[i - 1].value, to: cuts[i].value, shade });
            }
            const lines = cuts.map((cut) => ({
                value: cut.value,
                text: labelText(item.label, fmt(column, cut.value), cut.name),
            }));
            const single = distribution.type === 'percentiles' && cuts.length === 1;
            groups.push({
                ...base,
                ...cell,
                lines,
                fills,
                values: cuts.map((cut) => cut.value),
                tooltip: {
                    title: single ? `${cuts[0].name} of ${measure}` : `Distribution of ${measure}`,
                    rows: cuts.map((cut) => ({ label: cut.name, value: fmt(column, cut.value) })),
                },
            });
        }
    }

    function computeTrend(item: AnalyticsItem & { kind: 'trendLine' }) {
        let drawn = false;
        const colorField = encoding.color?.type === 'discrete' ? encoding.color.field : undefined;
        layout.panes.forEach((pane, index) => {
            const xAxis = layout.axes.find((axis) => axis.id === pane.xAxis);
            const yAxis = layout.axes.find((axis) => axis.id === pane.yAxis);
            if (!xAxis || !yAxis || typeof yAxis.domain[0] !== 'number') return;
            if (paneIsTotal[index]) return;
            const time = typeof xAxis.domain[0] === 'string';
            const marks = [...pane.marks].filter(isMark);
            const split = new Map<string, number[]>();
            for (const mark of marks) {
                const key =
                    item.perColor && colorField
                        ? JSON.stringify(rows[mark][colorField] ?? null)
                        : '';
                const list = split.get(key);
                if (list) list.push(mark);
                else split.set(key, [mark]);
            }
            for (const [key, group] of split) {
                const points = group.map((mark) => ({
                    x: xNumber(rows[mark][xAxis.field], time),
                    y: Number(rows[mark][yAxis.field]),
                }));
                const fit = fitTrend(points, {
                    type: item.model.type,
                    degree: item.model.type === 'polynomial' ? item.model.degree : undefined,
                    forceZeroIntercept: item.forceZeroIntercept,
                });
                if (!fit) continue;
                drawn = true;
                const name = trendNames[item.model.type];
                const member =
                    key && colorField
                        ? formatValue(
                              rows[group[0]][colorField] ?? null,
                              fields[colorField]?.format,
                          )
                        : '';
                const number = (v: number) => formatValue(v, { d3: '.4~g' });
                const tooltipRows: TooltipRow[] = [
                    { label: 'Equation', value: fit.equation(number) },
                    { label: 'R-squared', value: fit.rSquared.toFixed(4) },
                    { label: 'p-value', value: formatPValue(fit.pValue) },
                    { label: 'Points', value: String(fit.n) },
                ];
                if (fit.dropped > 0)
                    tooltipRows.push({ label: 'Left out (≤ 0)', value: String(fit.dropped) });
                groups.push({
                    type: 'trend',
                    item,
                    pane: index,
                    xAxis,
                    yAxis,
                    marks: group,
                    perColor: Boolean(key),
                    time,
                    fit,
                    tooltip: {
                        title: `${name} trend${member ? ` · ${member}` : ''}`,
                        rows: tooltipRows,
                    },
                });
            }
        });
        if (!drawn) warnings.push('A trend line needs a continuous axis across and down');
    }

    return boxes.length > 0
        ? { groups, warnings, models: { ...noModels(), boxes } }
        : { groups, warnings };
}

// Grow numeric axes so every reference line and band is on screen, the way the axis grows
// for a constant line far from the data
export function widenForAnalytics(
    layout: RenderInput['layout'],
    result: AnalyticsResult,
): RenderInput['layout'] {
    const extents = new Map<string, [number, number]>();
    for (const group of result.groups) {
        if (group.type !== 'reference') continue;
        const values = [...group.values, ...group.fills.flatMap((fill) => [fill.from, fill.to])];
        const extent = extents.get(group.axis.id) ?? [Infinity, -Infinity];
        for (const value of values) {
            if (!Number.isFinite(value)) continue;
            extent[0] = Math.min(extent[0], value);
            extent[1] = Math.max(extent[1], value);
        }
        extents.set(group.axis.id, extent);
    }
    if (extents.size === 0) return layout;
    return {
        ...layout,
        axes: layout.axes.map((axis) => {
            const extent = extents.get(axis.id);
            if (!extent || typeof axis.domain[0] !== 'number' || extent[0] > extent[1]) return axis;
            const [low, high] = axis.domain as [number, number];
            return { ...axis, domain: [Math.min(low, extent[0]), Math.max(high, extent[1])] };
        }),
    };
}
