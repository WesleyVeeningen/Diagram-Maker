// Mock query results and pane layouts in the shape the compiler (#13) will emit, one per
// mark type. Used by the unit tests and the test page. Deterministic: seeded random.

import type { Scalar } from '../spec/index.ts';
import type { Axis, HeaderNode, PaneLayout, RenderEncoding, Row } from './types.ts';

export interface RenderCase {
    id: string;
    title: string;
    layout: PaneLayout;
    rows: Row[];
    encoding: RenderEncoding;
}

/** mulberry32: small, fast, seedable. */
function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const SEGMENTS = ['Consumer', 'Corporate', 'Home Office'];
const REGIONS = ['Central', 'East', 'South', 'West'];
const CATEGORIES: Record<string, string[]> = {
    Furniture: ['Bookcases', 'Chairs', 'Furnishings', 'Tables'],
    'Office Supplies': ['Appliances', 'Art', 'Binders', 'Envelopes', 'Labels', 'Paper', 'Storage'],
    Technology: ['Accessories', 'Copiers', 'Machines', 'Phones'],
};
const SUBCATS = Object.values(CATEGORIES).flat();
const categoryOf = (sub: string) =>
    Object.keys(CATEGORIES).find((c) => CATEGORIES[c].includes(sub))!;

const FIELDS: RenderEncoding['fields'] = {
    sales: { label: 'Sales', format: 'currency' },
    profit: { label: 'Profit', format: 'currency' },
    discount: { label: 'Discount', format: 'percent' },
    quantity: { label: 'Quantity', format: 'number' },
    segment: { label: 'Segment' },
    region: { label: 'Region' },
    category: { label: 'Category' },
    sub_category: { label: 'Sub-Category' },
    customer: { label: 'Customer' },
    month: { label: 'Month of Order Date', format: 'month' },
    year: { label: 'Year of Order Date', format: { d3: 'd' } },
};

// ─── A tiny assembler: rows + shelf fields → PaneLayout ───────────────────────────────

interface MockShelves {
    rows: string[];
    cols: string[];
    /** Member order per discrete field; defaults to sorted. */
    order?: Record<string, Scalar[]>;
    x?: { field: string; time?: boolean; stack?: boolean; zero?: boolean };
    y?: { field: string; time?: boolean; stack?: boolean; zero?: boolean };
}

function sortKey(order: Scalar[] | undefined, v: Scalar): number | string {
    if (order) {
        const i = order.indexOf(v);
        return i < 0 ? order.length : i;
    }
    return typeof v === 'number' ? v : String(v);
}

/** Nest: only combinations present in the data (vizql.md §4). */
function headerTree(rows: Row[], fields: string[], order: MockShelves['order'] = {}): HeaderNode[] {
    if (fields.length === 0) return [];
    const [f, ...rest] = fields;
    const groups = new Map<Scalar, Row[]>();
    for (const r of rows) {
        const v = r[f] ?? null;
        let g = groups.get(v);
        if (!g) groups.set(v, (g = []));
        g.push(r);
    }
    const keys = [...groups.keys()].sort((a, b) => {
        const ka = sortKey(order[f], a);
        const kb = sortKey(order[f], b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    return keys.map((v) => ({
        field: f,
        value: v,
        children: headerTree(groups.get(v)!, rest, order),
    }));
}

function leafPaths(nodes: HeaderNode[], prefix: Scalar[] = []): string[] {
    return nodes.flatMap((n) =>
        n.children.length
            ? leafPaths(n.children, [...prefix, n.value])
            : [JSON.stringify([...prefix, n.value])],
    );
}

export function assemble(rows: Row[], s: MockShelves): PaneLayout {
    const rowHeaders = headerTree(rows, s.rows, s.order);
    const colHeaders = headerTree(rows, s.cols, s.order);
    const rowIndex = new Map(leafPaths(rowHeaders).map((k, i) => [k, i]));
    const colIndex = new Map(leafPaths(colHeaders).map((k, i) => [k, i]));
    const axes: Axis[] = [];
    const axisFor = (spec: MockShelves['x'], orientation: 'x' | 'y') => {
        if (!spec) return undefined;
        const id = `${orientation}:${spec.field}`;
        let lo = Infinity;
        let hi = -Infinity;
        if (spec.time) {
            const ts = rows.map((r) => String(r[spec.field])).sort();
            axes.push({
                id,
                field: spec.field,
                orientation,
                domain: [ts[0], ts[ts.length - 1]],
                sharedBy: orientation === 'x' ? 'column' : 'row',
            });
            return id;
        }
        // Stacked marks need the stacked extent, per pane and stack position.
        const sums = new Map<string, [number, number]>();
        for (const r of rows) {
            const v = Number(r[spec.field] ?? 0);
            if (spec.stack) {
                const other = orientation === 'x' ? s.y?.field : s.x?.field;
                const k =
                    JSON.stringify([...s.rows, ...s.cols].map((f) => r[f])) +
                    (other ? String(r[other]) : '');
                const acc = sums.get(k) ?? [0, 0];
                acc[v < 0 ? 1 : 0] += v;
                sums.set(k, acc);
                lo = Math.min(lo, acc[1]);
                hi = Math.max(hi, acc[0]);
            } else {
                lo = Math.min(lo, v);
                hi = Math.max(hi, v);
            }
        }
        if (spec.zero !== false) {
            lo = Math.min(0, lo);
            hi = Math.max(0, hi);
        }
        axes.push({
            id,
            field: spec.field,
            orientation,
            domain: [lo, hi],
            sharedBy: orientation === 'x' ? 'column' : 'row',
        });
        return id;
    };
    const xAxis = axisFor(s.x, 'x');
    const yAxis = axisFor(s.y, 'y');
    const buckets = new Map<string, number[]>();
    rows.forEach((r, i) => {
        const ri = s.rows.length
            ? rowIndex.get(JSON.stringify(s.rows.map((f) => r[f] ?? null)))!
            : 0;
        const ci = s.cols.length
            ? colIndex.get(JSON.stringify(s.cols.map((f) => r[f] ?? null)))!
            : 0;
        const k = `${ri}:${ci}`;
        let b = buckets.get(k);
        if (!b) buckets.set(k, (b = []));
        b.push(i);
    });
    const nRows = Math.max(1, rowIndex.size);
    const nCols = Math.max(1, colIndex.size);
    const panes: PaneLayout['panes'] = [];
    for (let row = 0; row < nRows; row++)
        for (let col = 0; col < nCols; col++)
            panes.push({
                row,
                col,
                marks: Uint32Array.from(buckets.get(`${row}:${col}`) ?? []),
                xAxis,
                yAxis,
                layer: 0,
            });
    return { rowHeaders, colHeaders, panes, axes };
}

// ─── The cases ───────────────────────────────────────────────────────────────────────

function months(n: number, from = '2025-01-01'): string[] {
    const d = new Date(from + 'T00:00:00Z');
    return Array.from({ length: n }, (_, i) => {
        const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i, 1));
        return m.toISOString().slice(0, 10);
    });
}

const round = (v: number, step = 1) => Math.round(v / step) * step;

/** Horizontal stacked bars: Rows Sub-Category, Columns SUM(Sales), Color Segment. */
function barCase(): RenderCase {
    const r = rng(1);
    const subs = [
        'Phones',
        'Chairs',
        'Storage',
        'Tables',
        'Binders',
        'Machines',
        'Accessories',
        'Copiers',
        'Bookcases',
        'Appliances',
    ];
    const rows: Row[] = [];
    subs.forEach((sub, i) => {
        const total = 330_000 - i * 26_000 + r() * 8000;
        const shares = [0.5 + r() * 0.06, 0.3 + r() * 0.04];
        shares.push(1 - shares[0] - shares[1]);
        SEGMENTS.forEach((seg, j) =>
            rows.push({ sub_category: sub, segment: seg, sales: round(total * shares[j]) }),
        );
    });
    return {
        id: 'bar',
        title: 'Bar: sales by sub-category, stacked by segment',
        rows,
        layout: assemble(rows, {
            rows: ['sub_category'],
            cols: [],
            order: { sub_category: subs },
            x: { field: 'sales', stack: true },
        }),
        encoding: {
            markType: 'bar',
            color: { field: 'segment', type: 'discrete', domain: SEGMENTS },
            fields: FIELDS,
        },
    };
}

/** Vertical bars under nested column headers: Columns Category / Sub-Category, Rows SUM(Profit). */
function nestedBarCase(): RenderCase {
    const r = rng(2);
    const rows: Row[] = SUBCATS.map((sub) => ({
        category: categoryOf(sub),
        sub_category: sub,
        profit: round((r() - 0.18) * 40_000, 10),
    }));
    return {
        id: 'bar-nested',
        title: 'Bar: profit by category / sub-category, nested column headers',
        rows,
        layout: assemble(rows, {
            rows: [],
            cols: ['category', 'sub_category'],
            y: { field: 'profit' },
        }),
        encoding: {
            markType: 'bar',
            label: ['profit'],
            stack: false,
            fields: { ...FIELDS, profit: { label: 'Profit', format: 'compact' } },
        },
    };
}

function trend(seg: number, i: number, r: () => number) {
    return round(
        (14_000 + seg * -4200) *
            (1 + i * 0.03) *
            (1 + 0.25 * Math.sin((i + seg) / 1.9)) *
            (0.9 + r() * 0.2),
    );
}

/** Lines: Columns MONTH(Order Date) continuous, Rows SUM(Sales), Color Segment. */
function lineCase(): RenderCase {
    const r = rng(3);
    const ms = months(24);
    const rows: Row[] = SEGMENTS.flatMap((segment, s) =>
        ms.map((month, i) => ({ month, segment, sales: trend(s, i, r) })),
    );
    return {
        id: 'line',
        title: 'Line: monthly sales by segment',
        rows,
        layout: assemble(rows, {
            rows: [],
            cols: [],
            x: { field: 'month', time: true },
            y: { field: 'sales' },
        }),
        encoding: {
            markType: 'line',
            color: { field: 'segment', type: 'discrete', domain: SEGMENTS },
            fields: FIELDS,
        },
    };
}

/** Lines across panes: Columns Region × MONTH discrete would be wide; use Year (discrete) / Region rows. */
function lineDiscreteCase(): RenderCase {
    const r = rng(4);
    const ms = months(12, '2026-01-01').map((m) => m.slice(0, 7));
    const rows: Row[] = REGIONS.slice(0, 2).flatMap((region, s) =>
        ms.map((month, i) => ({ region, month, sales: trend(s, i, r) })),
    );
    return {
        id: 'line-discrete',
        title: 'Line: discrete months, the line runs across panes',
        rows,
        layout: assemble(rows, { rows: ['region'], cols: ['month'], y: { field: 'sales' } }),
        encoding: {
            markType: 'line',
            fields: { ...FIELDS, month: { label: 'Month', format: { time: '%b' } } },
        },
    };
}

/** Stacked area: Columns MONTH continuous, Rows SUM(Sales), Color Segment. */
function areaCase(): RenderCase {
    const r = rng(5);
    const ms = months(18);
    const rows: Row[] = SEGMENTS.flatMap((segment, s) =>
        ms.map((month, i) => ({ month, segment, sales: trend(s, i, r) })),
    );
    return {
        id: 'area',
        title: 'Area: monthly sales, stacked by segment',
        rows,
        layout: assemble(rows, {
            rows: [],
            cols: [],
            x: { field: 'month', time: true },
            y: { field: 'sales', stack: true },
        }),
        encoding: {
            markType: 'area',
            color: { field: 'segment', type: 'discrete', domain: SEGMENTS },
            fields: FIELDS,
        },
    };
}

/** Scatter: Columns SUM(Sales), Rows SUM(Profit), Detail Customer, Color Segment. */
function circleCase(n = 300, id = 'circle'): RenderCase {
    const r = rng(6);
    const rows: Row[] = Array.from({ length: n }, (_, i) => {
        const sales = round(200 + Math.pow(r(), 2) * 12_000);
        const margin = (r() - 0.25) * 0.5;
        return {
            customer: `Customer ${String(i + 1).padStart(5, '0')}`,
            segment: SEGMENTS[Math.floor(r() * 3)],
            sales,
            profit: round(sales * margin + (r() - 0.5) * 600),
        };
    });
    return {
        id,
        title:
            id === 'circle'
                ? 'Circle: sales against profit per customer'
                : `Circle: ${n.toLocaleString('en-US')} marks`,
        rows,
        layout: assemble(rows, {
            rows: [],
            cols: [],
            x: { field: 'sales', zero: false },
            y: { field: 'profit', zero: false },
        }),
        encoding: {
            markType: 'circle',
            color: { field: 'segment', type: 'discrete', domain: SEGMENTS },
            detail: ['customer'],
            fields: FIELDS,
        },
    };
}

/** Heat map: Rows Sub-Category, Columns Region, Color SUM(Profit) diverging, Square. */
function squareCase(): RenderCase {
    const r = rng(7);
    const subs = SUBCATS.slice(0, 12);
    const rows: Row[] = subs.flatMap((sub) =>
        REGIONS.map((region) => ({
            sub_category: sub,
            region,
            profit: round((r() - 0.35) * 18_000, 10),
        })),
    );
    return {
        id: 'square',
        title: 'Square: profit by sub-category and region (heat map)',
        rows,
        layout: assemble(rows, { rows: ['sub_category'], cols: ['region'] }),
        encoding: {
            markType: 'square',
            color: { field: 'profit', type: 'continuous' },
            fields: FIELDS,
        },
    };
}

/** Crosstab: Rows Category / Sub-Category, Columns YEAR (discrete), Label SUM(Sales). */
function textCase(): RenderCase {
    const r = rng(8);
    const years = [2023, 2024, 2025, 2026];
    const subs = [...CATEGORIES.Furniture, ...CATEGORIES.Technology];
    const rows: Row[] = subs.flatMap((sub) =>
        years.map((year) => ({
            category: categoryOf(sub),
            sub_category: sub,
            year,
            sales: round(20_000 + r() * 90_000),
        })),
    );
    return {
        id: 'text',
        title: 'Text table: sales by category / sub-category and year',
        rows,
        layout: assemble(rows, { rows: ['category', 'sub_category'], cols: ['year'] }),
        encoding: { markType: 'text', label: ['sales'], fields: FIELDS },
    };
}

/** Shapes: Columns AVG(Discount), Rows SUM(Profit), Shape and Color Category, Detail Sub-Category × Region. */
function shapeCase(): RenderCase {
    const r = rng(9);
    const rows: Row[] = SUBCATS.flatMap((sub) =>
        REGIONS.map((region) => ({
            category: categoryOf(sub),
            sub_category: sub,
            region,
            discount: Math.round(r() * 40) / 100,
            profit: round((0.3 - r() * 0.8) * 12_000 + 2000),
        })),
    );
    return {
        id: 'shape',
        title: 'Shape: discount against profit, shape and colour by category',
        rows,
        layout: assemble(rows, {
            rows: [],
            cols: [],
            x: { field: 'discount', zero: false },
            y: { field: 'profit', zero: false },
        }),
        encoding: {
            markType: 'shape',
            color: { field: 'category', type: 'discrete' },
            shape: { field: 'category' },
            detail: ['sub_category', 'region'],
            fields: FIELDS,
        },
    };
}

/** Small multiples (vizql.md Ex 7): Columns Region × SUM(Sales), Rows Segment / Category. */
function smallMultiplesCase(): RenderCase {
    const r = rng(10);
    const rows: Row[] = SEGMENTS.flatMap((segment) =>
        Object.keys(CATEGORIES).flatMap((category) =>
            REGIONS.map((region) => ({
                segment,
                category,
                region,
                sales: round(20_000 + r() * 160_000),
            })),
        ),
    );
    return {
        id: 'small-multiples',
        title: 'Small multiples: Region × Sales by Segment / Category',
        rows,
        layout: assemble(rows, {
            rows: ['segment', 'category'],
            cols: ['region'],
            x: { field: 'sales' },
        }),
        encoding: { markType: 'bar', fields: FIELDS },
    };
}

export const PERF_MARKS = 10_000;

export function renderCases(): RenderCase[] {
    return [
        barCase(),
        nestedBarCase(),
        lineCase(),
        lineDiscreteCase(),
        areaCase(),
        circleCase(),
        squareCase(),
        textCase(),
        shapeCase(),
        smallMultiplesCase(),
    ];
}

export function perfCase(n = PERF_MARKS): RenderCase {
    return circleCase(n, 'perf');
}
