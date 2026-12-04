// Grand totals and subtotals in the pane grid (filters-analytics.md §4.6).
//
// The compiler plans them as a `totals` post step (compiler/totals.ts): which total lines
// each shelf gets, and a query that re-aggregates the underlying rows per grouping set.
// This file puts the answer on screen: a "Grand Total" header line at the start or end of
// the shelf, a "Total" line closing each group of a subtotalled level, and one pane per new
// line × every line of the other shelf, holding the total rows as marks.
//
// "Total using Automatic" reads the query's rows. Sum, Average, Minimum and Maximum are
// two-pass totals: they aggregate the marks on screen instead, here in JS.
import type {
    MeasureValuesMember,
    PaneGrid,
    PaneLayout as CompiledLayout,
    QueryPlan,
    TotalsStep,
} from '../../compiler/index.ts';
import type { Scalar, Totals } from '../../spec/index.ts';
import type { RenderInput } from '../compiled.ts';
import type { HeaderNode, Pane, Row } from '../types.ts';
import { max, mean, min, sum } from './stats.ts';

// Set on every total row, so analytics and tooltips can tell totals from marks
export const TOTAL_COLUMN = '$total';
export const GRAND_TOTAL_LABEL = 'Grand Total';
export const SUBTOTAL_LABEL = 'Total';

// Kept in sync with compiler/types.ts and compiler/totals.ts (render imports compiler
// types only)
const MEASURE_NAMES_COLUMN = '$measure_names';
const MEASURE_VALUES_COLUMN = '$measure_values';
const GROUPING_COLUMN = '$grouping';

export interface TotalsInput {
    input: RenderInput;
    compiled: { paneLayout: CompiledLayout; plan: QueryPlan };
    grid: Pick<PaneGrid, 'pages' | 'page'>;
    totals: Totals;
    // The rows of the totals query, or null when it had nothing to ask
    totalRows: readonly Row[] | null;
}

export function totalsStep(plan: QueryPlan): TotalsStep | undefined {
    return plan.post.find((step): step is TotalsStep => step.kind === 'totals');
}

// GROUPING() of a row that keeps exactly `keep` of `dims` (the compiler's groupingMask)
function maskOf(dims: readonly string[], keep: readonly string[]): number {
    let mask = 0;
    dims.forEach((dim, index) => {
        if (!keep.includes(dim)) mask += 2 ** (dims.length - 1 - index);
    });
    return mask;
}

const same = (a: Scalar | undefined, b: Scalar | undefined) => (a ?? null) === (b ?? null);

// One line of panes along a shelf, before slots: a header leaf, a subtotal or the grand total
interface Line {
    // Header levels this line keeps: the shelf's depth for a plain leaf
    level: number;
    // Values of the kept header levels
    prefix: Scalar[];
    // Index of the original leaf, for plain lines
    old?: number;
}

function extendShelf(
    roots: HeaderNode[],
    columns: string[],
    levels: number[],
    span: number,
    grandAt: 'start' | 'end',
): { roots: HeaderNode[]; lines: Line[] } {
    const depth = columns.length;
    if (depth === 0) return { roots, lines: [{ level: 0, prefix: [], old: 0 }] };
    const lines: Line[] = [];
    let leaf = 0;
    const total = (level: number, label: string): HeaderNode => ({
        field: columns[level],
        value: null,
        label,
        ...(span !== 1 ? { span } : {}),
        children: [],
    });

    const walk = (node: HeaderNode, level: number, prefix: Scalar[]): HeaderNode => {
        const values = [...prefix, node.value];
        if (node.children.length === 0) {
            lines.push({ level: depth, prefix: values, old: leaf++ });
            return node;
        }
        const children = node.children.map((child) => walk(child, level + 1, values));
        if (levels.includes(level + 1) && level + 1 < depth) {
            children.push(total(level + 1, SUBTOTAL_LABEL));
            lines.push({ level: level + 1, prefix: values });
        }
        return { ...node, children };
    };

    const grand = levels.includes(0);
    const grandLine: Line = { level: 0, prefix: [] };
    if (grand && grandAt === 'start') lines.push(grandLine);
    const walked = roots.map((root) => walk(root, 0, []));
    if (grand && grandAt === 'end') lines.push(grandLine);
    const grandNode = total(0, GRAND_TOTAL_LABEL);
    return {
        roots: grand
            ? grandAt === 'start'
                ? [grandNode, ...walked]
                : [...walked, grandNode]
            : walked,
        lines,
    };
}

function unpivot(rows: readonly Row[], members: MeasureValuesMember[]): Row[] {
    return rows.flatMap((row) =>
        members.map((member) => ({
            ...row,
            [MEASURE_NAMES_COLUMN]: member.pill,
            [MEASURE_VALUES_COLUMN]: row[member.column] ?? null,
        })),
    );
}

const twoPass = { sum, avg: mean, min, max };

// Total using Sum / Average / Minimum / Maximum: aggregate the marks of each group
function aggregateMarks(
    marks: readonly Row[],
    dims: string[],
    keep: string[],
    using: keyof typeof twoPass,
): Row[] {
    const groupBy = marks.some((mark) => MEASURE_NAMES_COLUMN in mark)
        ? [...keep, MEASURE_NAMES_COLUMN]
        : keep;
    const skip = new Set([...dims, MEASURE_NAMES_COLUMN, TOTAL_COLUMN]);
    const groups = new Map<string, Row[]>();
    for (const mark of marks) {
        const key = JSON.stringify(groupBy.map((column) => mark[column] ?? null));
        const group = groups.get(key);
        if (group) group.push(mark);
        else groups.set(key, [mark]);
    }
    const result: Row[] = [];
    for (const group of groups.values()) {
        const row: Record<string, Scalar> = {};
        for (const column of groupBy) row[column] = group[0][column] ?? null;
        const measures = new Set(Object.keys(group[0]).filter((column) => !skip.has(column)));
        for (const column of measures) {
            const values = group
                .map((mark) => mark[column])
                .filter((value): value is number => typeof value === 'number');
            row[column] =
                values.length === group.length && values.length > 0 ? twoPass[using](values) : null;
        }
        row[GROUPING_COLUMN] = maskOf(dims, keep);
        result.push(row);
    }
    return result;
}

export function withTotals({ input, compiled, grid, totals, totalRows }: TotalsInput): RenderInput {
    const step = totalsStep(compiled.plan);
    const { layout } = input;
    if (!step || layout.panes.length === 0) return input;
    if (step.rowLevels.length === 0 && step.colLevels.length === 0) return input;

    const shelves = compiled.paneLayout;
    const rowColumns = shelves.rows.headers.map((level) => level.column);
    const colColumns = shelves.columns.headers.map((level) => level.column);
    const rowSpan = Math.max(1, shelves.rows.axes.length);
    const colSpan = Math.max(1, shelves.columns.axes.length);
    const { dims } = step;
    const pageColumns = shelves.pages.map((level) => level.column);
    const page = grid.pages[grid.page] ?? [];

    // What a (row level, column level) total keeps of the view's dimensions
    const keepFor = (rowLevel: number, colLevel: number) => {
        const dropped = [...rowColumns.slice(rowLevel), ...colColumns.slice(colLevel)];
        return dims.filter((dim) => !dropped.includes(dim));
    };

    // The total rows of this page, from the query or from the marks
    let source: Row[];
    if (totals.using === 'automatic') {
        if (!totalRows) return input;
        source = totalRows.filter((row) =>
            pageColumns.every((column, index) => same(row[column], page[index])),
        );
        const unpivotStep = compiled.plan.post.find((s) => s.kind === 'unpivotMeasureValues');
        if (unpivotStep?.kind === 'unpivotMeasureValues') {
            source = unpivot(source, unpivotStep.measures);
        }
    } else {
        const marks = input.rows.filter((row) => !row[TOTAL_COLUMN]);
        const sets = new Map<string, string[]>();
        for (const r of [...step.rowLevels, rowColumns.length])
            for (const c of [...step.colLevels, colColumns.length]) {
                if (r === rowColumns.length && c === colColumns.length) continue;
                const keep = keepFor(r, c);
                sets.set(keep.join('|'), keep);
            }
        source = [...sets.values()].flatMap((keep) =>
            aggregateMarks(marks, dims, keep, totals.using as keyof typeof twoPass),
        );
    }

    const rowsShelf = extendShelf(
        layout.rowHeaders,
        rowColumns,
        step.rowLevels,
        rowSpan,
        totals.columnGrandTotalsAt === 'top' ? 'start' : 'end',
    );
    const colsShelf = extendShelf(
        layout.colHeaders,
        colColumns,
        step.colLevels,
        colSpan,
        totals.rowGrandTotalsAt === 'left' ? 'start' : 'end',
    );

    // Total rows by grouping set and the header values they keep
    const index = new Map<string, Row[]>();
    const keyOf = (mask: number, rowPrefix: Scalar[], colPrefix: Scalar[]) =>
        JSON.stringify([mask, rowPrefix, colPrefix]);
    const levelPairs: { r: number; c: number; mask: number }[] = [];
    for (let r = 0; r <= rowColumns.length; r++)
        for (let c = 0; c <= colColumns.length; c++)
            levelPairs.push({ r, c, mask: maskOf(dims, keepFor(r, c)) });
    for (const row of source) {
        const mask = Number(row[GROUPING_COLUMN] ?? 0);
        // Every (row level, col level) this mask can stand for
        for (const { r, c, mask: pairMask } of levelPairs) {
            if (pairMask !== mask) continue;
            const key = keyOf(
                mask,
                rowColumns.slice(0, r).map((column) => row[column] ?? null),
                colColumns.slice(0, c).map((column) => row[column] ?? null),
            );
            const list = index.get(key);
            if (list) list.push(row);
            else index.set(key, [row]);
        }
    }

    const oldPanes = new Map(layout.panes.map((pane) => [`${pane.row}:${pane.col}`, pane]));
    const oldPane = (row: number, col: number) => oldPanes.get(`${row}:${col}`);
    const rows: Row[] = [...input.rows];
    const panes: Pane[] = [];
    const added: { pane: Pane; marks: number[] }[] = [];

    rowsShelf.lines.forEach((rowLine, i) => {
        for (let rs = 0; rs < rowSpan; rs++) {
            colsShelf.lines.forEach((colLine, j) => {
                for (let cs = 0; cs < colSpan; cs++) {
                    const row = i * rowSpan + rs;
                    const col = j * colSpan + cs;
                    if (rowLine.old !== undefined && colLine.old !== undefined) {
                        const pane = oldPane(
                            rowLine.old * rowSpan + rs,
                            colLine.old * colSpan + cs,
                        );
                        if (pane) panes.push({ ...pane, row, col });
                        continue;
                    }
                    const yFrom = oldPane((rowLine.old ?? 0) * rowSpan + rs, 0);
                    const xFrom = oldPane(0, (colLine.old ?? 0) * colSpan + cs);
                    const mask = maskOf(dims, keepFor(rowLine.level, colLine.level));
                    const found = index.get(keyOf(mask, rowLine.prefix, colLine.prefix)) ?? [];
                    const marks: number[] = [];
                    for (const total of found) {
                        marks.push(rows.length);
                        rows.push({ ...total, [TOTAL_COLUMN]: true });
                    }
                    const pane: Pane = {
                        row,
                        col,
                        marks: Uint32Array.from(marks),
                        ...(xFrom?.xAxis ? { xAxis: xFrom.xAxis } : {}),
                        ...(yFrom?.yAxis ? { yAxis: yFrom.yAxis } : {}),
                        layer: 0,
                    };
                    panes.push(pane);
                    added.push({ pane, marks });
                }
            });
        }
    });

    return {
        ...input,
        rows,
        layout: {
            ...layout,
            rowHeaders: rowsShelf.roots,
            colHeaders: colsShelf.roots,
            panes,
            axes: widenAxes(layout.axes, added, rows, input),
        },
    };
}

// A total is usually far bigger than one mark: grow each axis to fit the new marks,
// stacked when bars or areas stack
function widenAxes(
    axes: RenderInput['layout']['axes'],
    added: { pane: Pane; marks: number[] }[],
    rows: readonly Row[],
    input: RenderInput,
): RenderInput['layout']['axes'] {
    const stacked =
        (input.encoding.stack ?? true) &&
        (input.encoding.markType === 'bar' || input.encoding.markType === 'area');
    return axes.map((axis) => {
        if (typeof axis.domain[0] !== 'number') return axis;
        let [low, high] = axis.domain as [number, number];
        for (const { pane, marks } of added) {
            const onAxis = axis.orientation === 'x' ? pane.xAxis : pane.yAxis;
            if (onAxis !== axis.id) continue;
            const crossId = axis.orientation === 'x' ? pane.yAxis : pane.xAxis;
            const cross = axes.find((a) => a.id === crossId)?.field;
            const sums = new Map<string, [number, number]>();
            for (const index of marks) {
                const value = rows[index][axis.field];
                if (typeof value !== 'number') continue;
                if (!stacked) {
                    low = Math.min(low, value);
                    high = Math.max(high, value);
                    continue;
                }
                const key = JSON.stringify(cross ? (rows[index][cross] ?? null) : null);
                const pair = sums.get(key) ?? [0, 0];
                pair[value < 0 ? 1 : 0] += value;
                sums.set(key, pair);
            }
            for (const [positive, negative] of sums.values()) {
                low = Math.min(low, negative);
                high = Math.max(high, positive);
            }
        }
        return { ...axis, domain: [low, high] };
    });
}
