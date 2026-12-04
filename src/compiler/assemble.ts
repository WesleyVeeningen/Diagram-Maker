// assemble(): the rows the marks query returned, laid out as a pane grid (vizql.md §4,
// "From expression to pane grid"). Pure, like compile().
//
// 1. Run the post steps: table calcs (step 8), the Measure Values unpivot, then the table
//    calc filters (step 9), which drop the marks they hide.
// 2. Split the marks by page and keep the page being shown.
// 3. Evaluate the Rows and Columns headers: distinct tuples (nest) or every combination
//    (cross, Show Empty), sorted per level.
// 4. One row of panes per row tuple and axis slot, same for columns. Each mark lands in the
//    pane of its tuples.
// 5. One axis per continuous pill, with a range shared by the whole view.
import { evaluateTableCalc } from '../calc/table-calcs/evaluate.ts';
import type { Diagnostic, Scalar } from '../spec/index.ts';
import { maskMarks } from './filters/mask.ts';
import {
    MEASURE_NAMES_COLUMN,
    MEASURE_VALUES_COLUMN,
    type Axis,
    type HeaderLevel,
    type HeaderNode,
    type Pane,
    type PaneGrid,
    type PaneLayout,
    type PaneLine,
    type PostStep,
    type QueryPlan,
    type Row,
    type ShelfLayout,
} from './types.ts';

export interface AssembleOptions {
    // Which page to lay out, as an index into PaneGrid.pages
    page?: number;
    // Guard rail: above this many panes, no panes are laid out (architecture.md §8)
    maxPanes?: number;
}

export const DEFAULT_MAX_PANES = 2500;

export function assemble(
    compiled: { plan: QueryPlan; paneLayout: PaneLayout },
    rows: Row[],
    options: AssembleOptions = {},
): PaneGrid {
    const layout = compiled.paneLayout;
    const warnings: Diagnostic[] = [];

    // Step 8 and 9 work on marks, so they run before the layout
    const allMarks = runPostSteps(compiled.plan.post, rows);

    // Pages: keep the marks of one page
    const pages = headerTuples(layout.pages, allMarks);
    const page = Math.min(Math.max(options.page ?? 0, 0), Math.max(pages.length - 1, 0));
    const pageKey = pages.length > 0 ? tupleKey(pages[page]) : undefined;
    const marks = allMarks.filter((mark) => tupleKey(markTuple(mark, layout.pages)) === pageKey);

    // Header tuples and the lines of panes they make
    const rowTuples = headerTuples(layout.rows.headers, marks);
    const colTuples = headerTuples(layout.columns.headers, marks);
    const rowLines = paneLines(rowTuples, layout.rows);
    const colLines = paneLines(colTuples, layout.columns);
    const rowSpan = Math.max(layout.rows.axes.length, 1);
    const colSpan = Math.max(layout.columns.axes.length, 1);

    // Put each mark in the bucket of its row and column tuple
    const rowIndex = indexTuples(rowTuples);
    const colIndex = indexTuples(colTuples);
    const buckets = new Map<string, number[]>();
    marks.forEach((mark, index) => {
        const row = rowIndex.get(tupleKey(markTuple(mark, layout.rows.headers)));
        const col = colIndex.get(tupleKey(markTuple(mark, layout.columns.headers)));
        if (row === undefined || col === undefined) return;
        const key = `${row}:${col}`;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(index);
        else buckets.set(key, [index]);
    });

    const panes: Pane[] = [];
    const paneCount = rowLines.length * colLines.length;
    const maxPanes = options.maxPanes ?? DEFAULT_MAX_PANES;
    if (paneCount > maxPanes) {
        warnings.push({
            severity: 'warning',
            message: `The view has ${paneCount} panes, more than ${maxPanes}`,
            path: [],
        });
    } else {
        rowLines.forEach((rowLine, row) => {
            colLines.forEach((colLine, col) => {
                const tupleRow = Math.floor(row / rowSpan);
                const tupleCol = Math.floor(col / colSpan);
                panes.push({
                    row,
                    col,
                    marks: buckets.get(`${tupleRow}:${tupleCol}`) ?? [],
                    xAxes: axisIds('x', layout.columns, colLine),
                    yAxes: axisIds('y', layout.rows, rowLine),
                });
            });
        });
    }

    return {
        pages,
        page,
        marks,
        rowHeaders: headerTree(rowTuples, layout.rows.headers.length, rowSpan),
        colHeaders: headerTree(colTuples, layout.columns.headers.length, colSpan),
        rows: rowLines,
        cols: colLines,
        panes,
        axes: buildAxes(layout, allMarks),
        warnings,
    };
}

// ---------------------------------------------------------------------------------------
// Post steps
// ---------------------------------------------------------------------------------------

export function runPostSteps(post: PostStep[], rows: Row[]): Row[] {
    let marks = rows;
    for (const step of post) {
        switch (step.kind) {
            // Step 8: partition, order and compute on the marks (src/calc/table-calcs)
            case 'tableCalc':
                marks = evaluateTableCalc(marks, step.calc);
                break;
            // One row per measure: Measure Names says which, Measure Values holds the value
            case 'unpivotMeasureValues':
                marks = marks.flatMap((row) =>
                    step.measures.map((measure) => ({
                        ...row,
                        [MEASURE_NAMES_COLUMN]: measure.pill,
                        [MEASURE_VALUES_COLUMN]: row[measure.column] ?? null,
                    })),
                );
                break;
            // Step 9: hide marks. Whatever step 8 computed stays as it was.
            case 'tableCalcFilter':
                marks = maskMarks(marks, step.column, step.keep);
                break;
        }
    }
    return marks;
}

// ---------------------------------------------------------------------------------------
// Sorting header values
// ---------------------------------------------------------------------------------------

// Text compares by code point, so 東京 comes after Zürich (fixtures/README.md). JS string
// comparison uses UTF-16 units, which differs for characters outside the BMP.
export function compareText(a: string, b: string): number {
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        const codeA = a.codePointAt(i) ?? 0;
        const codeB = b.codePointAt(j) ?? 0;
        if (codeA !== codeB) return codeA - codeB;
        i += codeA > 0xffff ? 2 : 1;
        j += codeB > 0xffff ? 2 : 1;
    }
    return a.length - i - (b.length - j);
}

const typeOrder = { boolean: 0, number: 1, string: 2 };

// Ascending, nulls last
export function compareValues(a: Scalar, b: Scalar): number {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'string' && typeof b === 'string') return compareText(a, b);
    if (typeof a === 'boolean' && typeof b === 'boolean') return a ? 1 : -1;
    return (
        typeOrder[typeof a as keyof typeof typeOrder] -
        typeOrder[typeof b as keyof typeof typeOrder]
    );
}

// Value order for one level, nulls last when sorting descending too
function directionComparator(direction: 'asc' | 'desc') {
    if (direction === 'asc') return compareValues;
    return (a: Scalar, b: Scalar) => {
        if (a === null || b === null) return compareValues(a, b);
        return compareValues(b, a);
    };
}

// The order of header level `index`, comparing whole tuples so a nested sort can look at
// the outer headers. `nested` is false where tuples aren't known yet (crossed domains).
function levelComparator(
    levels: HeaderLevel[],
    index: number,
    marks: Row[],
    nested: boolean,
): (a: Scalar[], b: Scalar[]) => number {
    const level = levels[index];
    const byValue = directionComparator(level.direction);

    // Fixed members (Measure Names) or a manual sort: listed members by position. Anything
    // not listed goes after them, in value order.
    const listed = level.members ?? level.order;
    if (listed) {
        const position = (value: Scalar) => {
            const at = listed.indexOf(value);
            return at === -1 ? listed.length : at;
        };
        return (a, b) =>
            position(a[index]) - position(b[index]) || compareValues(a[index], b[index]);
    }

    // Sort by field: each member's value sits in the sort column of its marks
    const sortColumn = level.sortColumn;
    if (sortColumn) {
        const keyLevels = nested && level.sortNested ? levels.slice(0, index + 1) : [level];
        const keyOf = (tuple: Scalar[]) =>
            tupleKey(nested && level.sortNested ? tuple.slice(0, index + 1) : [tuple[index]]);
        const values = new Map<string, Scalar>();
        for (const mark of marks) {
            values.set(tupleKey(markTuple(mark, keyLevels)), mark[sortColumn] ?? null);
        }
        return (a, b) =>
            byValue(values.get(keyOf(a)) ?? null, values.get(keyOf(b)) ?? null) ||
            compareValues(a[index], b[index]);
    }
    return (a, b) => byValue(a[index], b[index]);
}

// ---------------------------------------------------------------------------------------
// Header tuples, pane lines and header trees
// ---------------------------------------------------------------------------------------

function markTuple(mark: Row, levels: HeaderLevel[]): Scalar[] {
    return levels.map((level) => mark[level.column] ?? null);
}

// JSON keeps null apart from "null" and 1 apart from "1"
function tupleKey(tuple: Scalar[]): string {
    return JSON.stringify(tuple);
}

function indexTuples(tuples: Scalar[][]) {
    return new Map(tuples.map((tuple, index) => [tupleKey(tuple), index]));
}

// The header tuples of a shelf (or the pages), sorted. Nest keeps the combinations in the
// data, cross pads every combination of each level's values. No levels gives one empty
// tuple: a single row (or column) of panes.
export function headerTuples(levels: HeaderLevel[], marks: Row[]): Scalar[][] {
    if (levels.length === 0) return [[]];

    if (levels.some((level) => level.join === 'cross')) {
        const domains = levels.map((level, index) => {
            if (level.members) return level.members;
            // Each value at its own index, so the level's comparator can read it
            const compare = levelComparator(levels, index, marks, false);
            const values = distinct(marks.map((mark) => mark[level.column] ?? null));
            const at = (value: Scalar) => {
                const tuple: Scalar[] = new Array<Scalar>(index + 1).fill(null);
                tuple[index] = value;
                return tuple;
            };
            return values.sort((a, b) => compare(at(a), at(b)));
        });
        return domains.reduce<Scalar[][]>(
            (tuples, domain) => tuples.flatMap((tuple) => domain.map((v) => [...tuple, v])),
            [[]],
        );
    }

    const byKey = new Map<string, Scalar[]>();
    for (const mark of marks) {
        const tuple = markTuple(mark, levels);
        byKey.set(tupleKey(tuple), tuple);
    }
    const comparators = levels.map((_, index) => levelComparator(levels, index, marks, true));
    return [...byKey.values()].sort((a, b) => {
        for (const compare of comparators) {
            const order = compare(a, b);
            if (order !== 0) return order;
        }
        return 0;
    });
}

function distinct(values: Scalar[]): Scalar[] {
    const byKey = new Map(values.map((value) => [JSON.stringify(value), value]));
    return [...byKey.values()];
}

// Each tuple gets one line of panes per axis slot (concatenated measures), or one line
// when the shelf has no axis
function paneLines(tuples: Scalar[][], shelf: ShelfLayout): PaneLine[] {
    if (shelf.axes.length === 0) return tuples.map((tuple) => ({ tuple }));
    return tuples.flatMap((tuple) => shelf.axes.map((_, slot) => ({ tuple, slot })));
}

// Nested header cells. The tuples are sorted, so equal values at a level sit together.
export function headerTree(tuples: Scalar[][], depth: number, linesPerTuple: number) {
    function build(level: number, items: { tuple: Scalar[]; index: number }[]): HeaderNode[] {
        if (level >= depth) return [];
        const nodes: HeaderNode[] = [];
        let group: typeof items = [];

        const close = () => {
            if (group.length === 0) return;
            nodes.push({
                value: group[0].tuple[level],
                level,
                start: group[0].index * linesPerTuple,
                span: group.length * linesPerTuple,
                children: build(level + 1, group),
            });
        };
        for (const item of items) {
            const previous = group[0]?.tuple[level];
            if (group.length > 0 && tupleKey([previous]) !== tupleKey([item.tuple[level]])) {
                close();
                group = [];
            }
            group.push(item);
        }
        close();
        return nodes;
    }
    return build(
        0,
        tuples.map((tuple, index) => ({ tuple, index })),
    );
}

// ---------------------------------------------------------------------------------------
// Axes
// ---------------------------------------------------------------------------------------

function axisIds(orientation: 'x' | 'y', shelf: ShelfLayout, line: PaneLine): string[] {
    if (line.slot === undefined) return [];
    return shelf.axes[line.slot].pills.map((axisPill) => `${orientation}:${axisPill.pill}`);
}

function buildAxes(layout: PaneLayout, marks: Row[]): Axis[] {
    const axes: Axis[] = [];
    const shelves = [
        { orientation: 'x' as const, shelf: layout.columns, other: layout.rows },
        { orientation: 'y' as const, shelf: layout.rows, other: layout.columns },
    ];

    for (const { orientation, shelf, other } of shelves) {
        for (const slot of shelf.axes) {
            const slotAxes = slot.pills.map((axisPill, index): Axis => {
                const layer = layout.layers.find((candidate) => candidate.id === axisPill.layer);
                // Stacked marks need the range of the stacks, not of single marks
                const stackBy = layer?.stacked ? stackKeyColumns(layout, other) : undefined;
                return {
                    id: `${orientation}:${axisPill.pill}`,
                    orientation,
                    pill: axisPill.pill,
                    column: axisPill.column,
                    caption: axisPill.caption,
                    side: index === 0 ? 'primary' : 'secondary',
                    domain: axisDomain(marks, axisPill.column, axisPill.includeZero, stackBy),
                };
            });

            // Synchronized dual axes share one range
            if (slot.synchronized && slotAxes.length === 2) {
                const shared = unionDomain(slotAxes[0].domain, slotAxes[1].domain);
                for (const axis of slotAxes) axis.domain = shared;
            }
            axes.push(...slotAxes);
        }
    }
    return axes;
}

// Marks stack when they share a pane and a position along the other axis
function stackKeyColumns(layout: PaneLayout, other: ShelfLayout): string[] {
    const headers = [...layout.pages, ...layout.rows.headers, ...layout.columns.headers];
    const otherAxes = other.axes.flatMap((slot) => slot.pills);
    return [...headers.map((level) => level.column), ...otherAxes.map((p) => p.column)];
}

function axisDomain(
    marks: Row[],
    column: string,
    includeZero: boolean,
    stackBy: string[] | undefined,
): Axis['domain'] {
    const values = marks.map((mark) => mark[column]).filter((value) => value != null);
    if (values.length === 0) return includeZero ? [0, 0] : null;

    // Dates and other text: the first and last value
    if (values.some((value) => typeof value !== 'number')) {
        const sorted = values.map(String).sort(compareText);
        return [sorted[0], sorted[sorted.length - 1]];
    }

    let numbers = values as number[];
    if (stackBy) {
        // Positive and negative marks stack away from zero separately
        const positive = new Map<string, number>();
        const negative = new Map<string, number>();
        for (const mark of marks) {
            const value = mark[column];
            if (typeof value !== 'number') continue;
            const key = JSON.stringify(stackBy.map((name) => mark[name] ?? null));
            const totals = value >= 0 ? positive : negative;
            totals.set(key, (totals.get(key) ?? 0) + value);
        }
        numbers = [...positive.values(), ...negative.values(), 0];
    }

    // A loop, not Math.min(...numbers): spreading 100k marks overflows the stack
    let min = includeZero ? 0 : numbers[0];
    let max = includeZero ? 0 : numbers[0];
    for (const value of numbers) {
        if (value < min) min = value;
        if (value > max) max = value;
    }
    return [min, max];
}

function unionDomain(a: Axis['domain'], b: Axis['domain']): Axis['domain'] {
    if (!a) return b;
    if (!b) return a;
    if (typeof a[0] === 'number' && typeof b[0] === 'number') {
        return [Math.min(a[0], b[0]), Math.max(a[1] as number, b[1] as number)];
    }
    return a;
}
