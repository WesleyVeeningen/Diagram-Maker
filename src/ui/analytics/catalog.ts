// The Analytics pane's palette: what each entry adds, and where it can be dropped.
// Pure, so the drop rules and the items they build are tested without a DOM.
//
// Reference lines, bands and distributions drop on an axis at a scope (Table, Pane, Cell).
// A trend line drops on a model. Totals drop on which totals to show. A forecast and
// clusters drop on the whole view (#34); a box plot on an axis like a reference line.
import type { RenderInput } from '../../render/index.ts';
import type { AnalyticsItem, AnalyticsValue, Id, Sheet } from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';
import { addItemsCommand, subtotalsCommand, totalsCommand, type NewItem } from './commands.ts';

export type Scope = 'table' | 'pane' | 'cell';
export type TrendType = 'linear' | 'logarithmic' | 'exponential' | 'power' | 'polynomial';
export type TotalsTarget = 'subtotals' | 'columnGrand' | 'rowGrand';

export type DropTarget =
    | { kind: 'axis'; pillId: Id; scope: Scope }
    | { kind: 'model'; model: TrendType }
    | { kind: 'totals'; which: TotalsTarget }
    | { kind: 'forecast' }
    | { kind: 'cluster' };

export interface PaletteItem {
    key: string;
    group: 'Summarize' | 'Model' | 'Custom';
    label: string;
    // What the drop zones offer while it is dragged
    targets: DropTarget['kind'];
}

export const palette: PaletteItem[] = [
    { key: 'constant', group: 'Summarize', label: 'Constant Line', targets: 'axis' },
    { key: 'average', group: 'Summarize', label: 'Average Line', targets: 'axis' },
    { key: 'medianQuartiles', group: 'Summarize', label: 'Median with Quartiles', targets: 'axis' },
    { key: 'percentile', group: 'Summarize', label: 'Percentile Line', targets: 'axis' },
    { key: 'totals', group: 'Summarize', label: 'Totals', targets: 'totals' },
    { key: 'boxPlot', group: 'Summarize', label: 'Box Plot', targets: 'axis' },
    { key: 'averageCI', group: 'Model', label: 'Average with 95% CI', targets: 'axis' },
    { key: 'medianCI', group: 'Model', label: 'Median with 95% CI', targets: 'axis' },
    { key: 'trend', group: 'Model', label: 'Trend Line', targets: 'model' },
    { key: 'forecast', group: 'Model', label: 'Forecast', targets: 'forecast' },
    { key: 'cluster', group: 'Model', label: 'Cluster', targets: 'cluster' },
    { key: 'referenceLine', group: 'Custom', label: 'Reference Line', targets: 'axis' },
    { key: 'referenceBand', group: 'Custom', label: 'Reference Band', targets: 'axis' },
    { key: 'distributionBand', group: 'Custom', label: 'Distribution Band', targets: 'axis' },
];

export const scopeLabels: Record<Scope, string> = { table: 'Table', pane: 'Pane', cell: 'Cell' };

export const trendLabels: Record<TrendType, string> = {
    linear: 'Linear',
    logarithmic: 'Logarithmic',
    exponential: 'Exponential',
    power: 'Power',
    polynomial: 'Polynomial',
};

export const totalsLabels: Record<TotalsTarget, string> = {
    subtotals: 'Subtotals',
    columnGrand: 'Column Grand Totals',
    rowGrand: 'Row Grand Totals',
};

// A measure axis in the view an item can be drawn against
export interface ViewAxis {
    pillId: Id;
    caption: string;
    orientation: 'x' | 'y';
    field: Id;
    aggregation: NonNullable<Extract<AnalyticsValue, { source: 'measure' }>['aggregation']>;
    // Mean of the marks on it, to start a constant line somewhere sensible
    average: number;
}

export interface DropContext {
    sheet: Sheet;
    axes: ViewAxis[];
    // Some pane has a continuous axis across and down
    trendable: boolean;
    // Some pane has a continuous date across and a measure up
    forecastable: boolean;
    // Measures in the view a clustering can use, axes first
    measures: { field: Id; caption: string }[];
    // Header pills on Rows and Columns that can carry a subtotal (not the innermost)
    subtotalPills: Id[];
    rowHeaders: number;
    columnHeaders: number;
}

// What the view on screen allows, from the sheet and the renderer input
export function dropContext(sheet: Sheet, input: RenderInput | undefined): DropContext {
    const axes: ViewAxis[] = [];
    const layout = input?.layout;
    for (const axis of layout?.axes ?? []) {
        if (typeof axis.domain[0] !== 'number') continue;
        const pillId = axis.id.slice(2);
        const pill = [...sheet.rows, ...sheet.columns].find((p) => p.id === pillId);
        if (!pill) continue;
        let total = 0;
        let count = 0;
        for (const row of input!.rows) {
            const value = row[axis.field];
            if (typeof value === 'number' && !row.$total) {
                total += value;
                count++;
            }
        }
        axes.push({
            pillId,
            caption: input!.encoding.fields?.[axis.field]?.label ?? pill.field,
            orientation: axis.orientation,
            field: pill.field,
            aggregation: pill.aggregation ?? 'sum',
            average: count > 0 ? total / count : 0,
        });
    }
    const trendable = (layout?.panes ?? []).some((pane) => pane.xAxis && pane.yAxis);
    const axisById = new Map((layout?.axes ?? []).map((axis) => [axis.id, axis]));
    const forecastable = (layout?.panes ?? []).some((pane) => {
        const x = pane.xAxis ? axisById.get(pane.xAxis) : undefined;
        const y = pane.yAxis ? axisById.get(pane.yAxis) : undefined;
        return typeof x?.domain[0] === 'string' && typeof y?.domain[0] === 'number';
    });
    const measures: { field: Id; caption: string }[] = [];
    const addMeasure = (field: Id, caption: string) => {
        if (!measures.some((m) => m.field === field)) measures.push({ field, caption });
    };
    for (const axis of axes) addMeasure(axis.field, axis.caption);
    const encodings = sheet.layers[0]?.encodings;
    for (const pill of [encodings?.color, encodings?.size, ...(encodings?.detail ?? [])]) {
        if (pill?.aggregation) addMeasure(pill.field, pill.field);
    }
    const headers = (shelf: Sheet['rows']) =>
        shelf.filter((pill) => !pill.kind || pill.kind === 'discrete');
    // Headers are the discrete pills in front of the first axis; a cheap, safe reading
    const rowHeaders = layout ? depth(layout.rowHeaders) : headers(sheet.rows).length;
    const columnHeaders = layout ? depth(layout.colHeaders) : headers(sheet.columns).length;
    const outer = (shelf: Sheet['rows'], count: number) =>
        shelf.slice(0, Math.max(0, count - 1)).map((pill) => pill.id);
    return {
        sheet,
        axes,
        trendable,
        forecastable,
        measures,
        subtotalPills: [...outer(sheet.rows, rowHeaders), ...outer(sheet.columns, columnHeaders)],
        rowHeaders,
        columnHeaders,
    };
}

function depth(nodes: { children: { children: unknown[] }[] }[]): number {
    let deepest = 0;
    const walk = (list: { children: unknown[] }[], level: number) => {
        for (const node of list) {
            deepest = Math.max(deepest, level);
            walk(node.children as { children: unknown[] }[], level + 1);
        }
    };
    walk(nodes, 1);
    return deepest;
}

// The drop targets a palette entry offers on this view, and whether each is allowed
export function targetsFor(
    item: PaletteItem,
    context: DropContext,
): { target: DropTarget; label: string; group?: string; disabled?: string }[] {
    if (item.targets === 'axis') {
        return context.axes.flatMap((axis) =>
            (['table', 'pane', 'cell'] as const).map((scope) => ({
                target: { kind: 'axis' as const, pillId: axis.pillId, scope },
                label: scopeLabels[scope],
                group: axis.caption,
            })),
        );
    }
    if (item.targets === 'model') {
        return (Object.keys(trendLabels) as TrendType[]).map((model) => ({
            target: { kind: 'model' as const, model },
            label: trendLabels[model],
            disabled: context.trendable ? undefined : 'Needs a continuous axis across and down',
        }));
    }
    const has = (kind: string) => context.sheet.analytics.some((a) => a.kind === kind);
    if (item.targets === 'forecast') {
        const disabled = has('forecast')
            ? 'Already in the view'
            : context.forecastable
              ? undefined
              : 'Needs a continuous date across and a measure up';
        const along = context.axes.filter((axis) => axis.orientation === 'y');
        return [
            {
                target: { kind: 'forecast' as const },
                label: 'Forecast',
                group: along.map((axis) => axis.caption).join(', ') || undefined,
                disabled,
            },
        ];
    }
    if (item.targets === 'cluster') {
        const disabled = has('cluster')
            ? 'Already in the view'
            : context.measures.length === 0
              ? 'Needs a measure in the view'
              : undefined;
        return [{ target: { kind: 'cluster' as const }, label: 'Clusters', disabled }];
    }
    const { totals } = context.sheet;
    return (Object.keys(totalsLabels) as TotalsTarget[]).map((which) => {
        let disabled: string | undefined;
        if (which === 'subtotals' && context.subtotalPills.length === 0)
            disabled = 'Needs two or more headers on Rows or Columns';
        if (which === 'columnGrand' && context.rowHeaders === 0) disabled = 'Needs headers on Rows';
        if (which === 'rowGrand' && context.columnHeaders === 0)
            disabled = 'Needs headers on Columns';
        if (which === 'columnGrand' && totals.columnGrandTotals) disabled = 'Already shown';
        if (which === 'rowGrand' && totals.rowGrandTotals) disabled = 'Already shown';
        return { target: { kind: 'totals' as const, which }, label: totalsLabels[which], disabled };
    });
}

// Dialogs open right after these drops, since their value is the user's to pick
export const editAfterDrop = new Set([
    'constant',
    'referenceLine',
    'referenceBand',
    'distributionBand',
]);

// A round number near `value`, two significant digits
export function roundNice(value: number): number {
    if (!Number.isFinite(value) || value === 0) return 0;
    const magnitude = 10 ** (Math.floor(Math.log10(Math.abs(value))) - 1);
    return Math.round(value / magnitude) * magnitude;
}

// The items a drop adds
export function buildItems(key: string, target: DropTarget, context: DropContext): NewItem[] {
    if (target.kind === 'forecast') {
        return [
            {
                kind: 'forecast',
                length: { mode: 'auto' },
                model: { mode: 'auto' },
                ignoreLast: 0,
                fillMissingWithZero: false,
                predictionInterval: 0.95,
            },
        ];
    }
    if (target.kind === 'cluster') {
        if (context.measures.length === 0) return [];
        return [
            {
                kind: 'cluster',
                clusters: 'auto',
                variables: context.measures.map((m) => m.field),
            },
        ];
    }
    if (target.kind === 'model') {
        return [
            {
                kind: 'trendLine',
                model:
                    target.model === 'polynomial'
                        ? { type: 'polynomial', degree: 3 }
                        : { type: target.model },
                perColor: true,
                confidenceBands: true,
                forceZeroIntercept: false,
            },
        ];
    }
    if (target.kind !== 'axis') return [];
    const axis = context.axes.find((a) => a.pillId === target.pillId);
    if (!axis) return [];
    const on = { scope: target.scope, axisPillId: axis.pillId };
    const measure = (computation: 'avg' | 'median' | 'min' | 'max') => ({
        source: 'measure' as const,
        field: axis.field,
        aggregation: axis.aggregation,
        computation,
    });
    const line = (
        value: AnalyticsValue,
        label: Extract<AnalyticsItem, { kind: 'referenceLine' }>['label'],
        confidence?: number,
    ): NewItem => ({
        kind: 'referenceLine',
        ...on,
        value,
        label,
        ...(confidence ? { confidence } : {}),
    });
    switch (key) {
        case 'constant':
            return [
                line({ source: 'constant', value: roundNice(axis.average) }, { mode: 'value' }),
            ];
        case 'average':
        case 'referenceLine':
            return [line(measure('avg'), { mode: 'value' })];
        case 'averageCI':
            return [line(measure('avg'), { mode: 'value' }, 0.95)];
        case 'medianCI':
            return [line(measure('median'), { mode: 'value' }, 0.95)];
        case 'medianQuartiles':
            return [
                line(measure('median'), { mode: 'value' }),
                {
                    kind: 'distributionBand',
                    ...on,
                    distribution: { type: 'percentiles', values: [25, 75] },
                    symmetric: false,
                    label: { mode: 'none' },
                },
            ];
        case 'percentile':
            return [
                {
                    kind: 'distributionBand',
                    ...on,
                    distribution: { type: 'percentiles', values: [90] },
                    symmetric: false,
                    label: { mode: 'computation' },
                },
            ];
        case 'referenceBand':
            return [
                {
                    kind: 'referenceBand',
                    ...on,
                    from: measure('min'),
                    to: measure('max'),
                    label: { mode: 'none' },
                },
            ];
        case 'boxPlot':
            return [{ kind: 'boxPlot', ...on, whiskers: 'iqr', hideUnderlyingMarks: false }];
        case 'distributionBand':
            return [
                {
                    kind: 'distributionBand',
                    ...on,
                    distribution: { type: 'stdDev', factors: [-1, 1], sample: true },
                    symmetric: true,
                    label: { mode: 'none' },
                },
            ];
        default:
            return [];
    }
}

// The one command a drop runs
export function dropCommand(
    item: PaletteItem,
    target: DropTarget,
    context: DropContext,
): Command | null {
    const sheetId = context.sheet.id;
    if (target.kind === 'totals') {
        if (target.which === 'subtotals')
            return subtotalsCommand(sheetId, true, context.subtotalPills);
        return target.which === 'columnGrand'
            ? totalsCommand(sheetId, 'Show column grand totals', { columnGrandTotals: true })
            : totalsCommand(sheetId, 'Show row grand totals', { rowGrandTotals: true });
    }
    const items = buildItems(item.key, target, context);
    if (items.length === 0) return null;
    const label = target.kind === 'model' ? `${trendLabels[target.model]} Trend Line` : item.label;
    return addItemsCommand(sheetId, label, items);
}

// A short name for an item in the pane list, the menu and undo labels
export function itemLabel(item: AnalyticsItem): string {
    switch (item.kind) {
        case 'referenceLine': {
            const value = item.value;
            const name =
                value.source === 'constant'
                    ? 'Constant Line'
                    : value.source === 'parameter'
                      ? 'Parameter Line'
                      : `${{ total: 'Total', sum: 'Sum', min: 'Minimum', max: 'Maximum', avg: 'Average', median: 'Median' }[value.computation]} Line`;
            return item.confidence ? `${name} with ${Math.round(item.confidence * 100)}% CI` : name;
        }
        case 'referenceBand':
            return 'Reference Band';
        case 'distributionBand':
            return item.distribution.type === 'percentiles' && item.distribution.values.length === 1
                ? 'Percentile Line'
                : 'Distribution Band';
        case 'trendLine':
            return `${trendLabels[item.model.type]} Trend Line`;
        case 'boxPlot':
            return 'Box Plot';
        case 'forecast':
            return 'Forecast';
        case 'cluster':
            return 'Clusters';
    }
}
