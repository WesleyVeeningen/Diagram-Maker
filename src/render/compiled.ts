// Adapter from the compiler's output (#13: compile() → PaneLayout, assemble() → PaneGrid)
// to the renderer's input. The renderer was built against architecture.md §4.4 before #13
// landed; this keeps both shapes working and is the one place that knows the difference.

import type {
    EncodingRef,
    HeaderNode as GridHeader,
    PaneGrid,
    PaneLayout as CompiledLayout,
    QueryColumn,
    QueryPlan,
    ResolvedMarkType,
} from '../compiler/index.ts';
import type {
    FieldInfo,
    ValueFormat,
    HeaderNode,
    PaneLayout,
    RenderEncoding,
    RenderMarkType,
    Row,
} from './types.ts';

export interface RenderInput {
    layout: PaneLayout;
    rows: readonly Row[];
    encoding: RenderEncoding;
}

/** Mark types the renderer doesn't draw yet fall back to the nearest one it does. */
const MARK: Record<ResolvedMarkType, RenderMarkType> = {
    bar: 'bar',
    line: 'line',
    area: 'area',
    square: 'square',
    circle: 'circle',
    shape: 'shape',
    text: 'text',
    gantt: 'bar',
    map: 'circle',
    pie: 'circle',
    polygon: 'area',
};

// Aggregations that keep a date part's values as they are: MAX(YEAR(Order Date)) is a year
const KEEPS_VALUES = new Set<QueryColumn['aggregation']>([undefined, 'min', 'max', 'attr']);

// How a query column is written when the compiler knows better than the renderer's default.
// A date part is a whole number (YEAR 2023, MONTH 7), never 2,023.
function columnFormat(column: QueryColumn): ValueFormat | undefined {
    if (column.date?.mode === 'part' && KEEPS_VALUES.has(column.aggregation)) return 'integer';
    return undefined;
}

/**
 * Renderer input for one Marks card of an assembled grid. Dual axes and several cards
 * draw only `layerIndex` for now (the secondary axis is a follow-up).
 */
export function fromPaneGrid(
    grid: PaneGrid,
    { paneLayout: compiled, plan }: { paneLayout: CompiledLayout; plan: QueryPlan },
    layerIndex = 0,
): RenderInput {
    const formats = new Map<string, ValueFormat>();
    for (const column of plan.columns) {
        const format = columnFormat(column);
        if (format) formats.set(column.name, format);
    }
    const fields: Record<string, FieldInfo> = {};
    const caption = (column: string, label: string) => {
        const format = formats.get(column);
        fields[column] ??= format ? { label, format } : { label };
    };
    const memberCaption = new Map((compiled.measureValues ?? []).map((m) => [m.pill, m.caption]));

    const headers = (
        nodes: GridHeader[],
        levels: CompiledLayout['rows']['headers'],
    ): HeaderNode[] =>
        nodes.map((n) => {
            const level = levels[n.level];
            caption(level.column, level.caption);
            const label = typeof n.value === 'string' ? memberCaption.get(n.value) : undefined;
            return {
                field: level.column,
                value: n.value,
                ...(label !== undefined ? { label } : {}),
                // A leaf covers one pane line per axis slot (concatenated measures)
                ...(n.children.length === 0 && n.span !== 1 ? { span: n.span } : {}),
                children: headers(n.children, levels),
            };
        });

    const layout: PaneLayout = {
        rowHeaders: headers(grid.rowHeaders, compiled.rows.headers),
        colHeaders: headers(grid.colHeaders, compiled.columns.headers),
        panes: grid.panes.map((p) => ({
            row: p.row,
            col: p.col,
            marks: Uint32Array.from(p.marks),
            xAxis: p.xAxes[0],
            yAxis: p.yAxes[0],
            layer: 0,
        })),
        axes: grid.axes
            .filter((a) => a.side === 'primary')
            .map((a) => {
                caption(a.column, a.caption);
                return {
                    id: a.id,
                    field: a.column,
                    orientation: a.orientation,
                    // No domain means no numbers to draw: a unit axis keeps the frame.
                    domain: a.domain ?? [0, 1],
                    sharedBy: a.orientation === 'x' ? ('column' as const) : ('row' as const),
                };
            }),
    };

    const layer = compiled.layers[layerIndex];
    const enc = layer?.encodings;
    const ref = (r: EncodingRef | undefined) => {
        if (r) caption(r.column, r.caption);
        return r?.column;
    };
    const refs = (rs: EncodingRef[] | undefined) => (rs ?? []).map((r) => ref(r)!);
    const encoding: RenderEncoding = {
        markType: layer ? MARK[layer.markType] : 'text',
        ...(enc?.color ? { color: { field: ref(enc.color)!, type: enc.color.kind } } : {}),
        ...(enc?.size ? { size: { field: ref(enc.size)!, type: enc.size.kind } } : {}),
        ...(enc?.shape ? { shape: { field: ref(enc.shape)! } } : {}),
        ...(enc?.path ? { path: ref(enc.path)! } : {}),
        label: refs(enc?.label),
        detail: refs(enc?.detail),
        tooltip: refs(enc?.tooltip),
        stack: layer?.stacked ?? false,
        fields,
    };
    return { layout, rows: grid.marks, encoding };
}
