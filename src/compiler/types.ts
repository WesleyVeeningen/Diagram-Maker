// The compiler's public shapes. compile() turns a sheet into a QueryPlan (SQL plus how to
// read it back) and a PaneLayout (the structure of the pane grid). assemble() then fills
// that structure with the rows the SQL returned.
import type {
    Aggregation,
    DataType,
    DateOption,
    Diagnostic,
    FieldId,
    Id,
    Kind,
    MarkType,
    Parameter,
    Scalar,
} from '../spec/index.ts';
import type { ResolvedTableCalc } from '../calc/table-calcs/types.ts';
import type { MarkTest } from './filters/mask.ts';

// ---------------------------------------------------------------------------------------
// Table algebra (vizql.md §4)
// ---------------------------------------------------------------------------------------

// O = ordinal (discrete, headers), Q = quantitative (continuous, axis)
export type AlgebraExpr =
    | { op: 'empty' }
    | { op: 'field'; pill: Id; type: 'O' | 'Q'; caption: string }
    // nest = only combinations in the data, cross = every combination,
    // concat = one after the other, layer = dual axis (Polaris z), one pane for both
    | { op: 'nest' | 'cross' | 'concat' | 'layer'; terms: AlgebraExpr[] };

// ---------------------------------------------------------------------------------------
// Query plan
// ---------------------------------------------------------------------------------------

// One column of the marks query, named "d0", "d1", ... for dimensions and "m0", ... for
// measures. Two pills that ask for the same thing (SUM(Sales) on Rows and on Label) share
// one column.
export interface QueryColumn {
    name: string;
    role: 'dimension' | 'measure';
    // The SELECT expression, already aggregated for measures
    sql: string;
    field: FieldId;
    date?: DateOption;
    // Only for measures. Undefined when measures are disaggregated.
    aggregation?: Aggregation;
    // Type of the values the column returns
    dataType: DataType;
    // Display caption, like "SUM(Sales)" or "YEAR(Order Date)"
    caption: string;
    // Every pill that reads this column
    pills: Id[];
}

// Generated columns that only exist after the Measure Values unpivot (assemble)
export const MEASURE_NAMES_COLUMN = '$measure_names';
export const MEASURE_VALUES_COLUMN = '$measure_values';

export interface MeasureValuesMember {
    pill: Id;
    column: string;
    caption: string;
}

// Steps that run in JS on the query result, in this order (architecture.md §6 steps 8-9).
// Table calcs (#23) run first, so each measure's calc sees its own column. Totals add their
// own kinds here, before the table calc filters.
export type PostStep =
    // Step 8: a table calc writes its column on every mark (src/calc/table-calcs)
    | { kind: 'tableCalc'; calc: ResolvedTableCalc }
    | { kind: 'unpivotMeasureValues'; measures: MeasureValuesMember[] }
    // Step 8: grand totals, subtotals and analytics totals (#29, compiler/totals.ts). `sql`
    // re-aggregates the rows of the surviving marks for each grouping set; null when the
    // totals come from the marks alone (Total using Sum, Average, ...). assemble() skips
    // this step: src/render/analytics places the total rows in the grid.
    | {
          kind: 'totals';
          sql: string | null;
          // The view's dimension columns, in the order of the GROUPING() bits
          dims: string[];
          // Total lines per shelf, as the number of header levels each one keeps: 0 is
          // the grand total, k a subtotal under level k - 1
          rowLevels: number[];
          colLevels: number[];
      }
    // Step 9: hide the marks whose value in `column` fails the test. Never recomputes step 8.
    | { kind: 'tableCalcFilter'; filter: Id; column: string; keep: MarkTest };

export interface QueryPlan {
    // Columns and Rows as table algebra
    algebra: { x: AlgebraExpr; y: AlgebraExpr };
    // The dimension columns the query groups by (the view's level of detail)
    lod: string[];
    columns: QueryColumn[];
    post: PostStep[];
}

// ---------------------------------------------------------------------------------------
// Pane layout: the structure of the grid, before any data
// ---------------------------------------------------------------------------------------

// One discrete field that draws headers (or splits pages)
export interface HeaderLevel {
    pill: Id;
    // Result column holding the header values
    column: string;
    caption: string;
    // How this level combines with the levels before it: nest keeps only combinations in
    // the data, cross pads every combination (Show Empty Rows/Columns)
    join: 'nest' | 'cross';
    direction: 'asc' | 'desc';
    // Manual sort: these members first, in this order, the rest after them ascending
    order?: Scalar[];
    // Sort by field: the result column with each member's sort value (compiler/filters).
    // Nested sorts look the value up per outer header, so each pane sorts on its own.
    sortColumn?: string;
    sortNested?: boolean;
    // A fixed list of members in display order, instead of the values in the data.
    // Measure Names uses it: its members are the Measure Values pills.
    members?: Scalar[];
}

// A continuous pill that draws an axis
export interface AxisPill {
    pill: Id;
    column: string;
    caption: string;
    // The Marks card (layer) that draws this measure
    layer: Id;
    // Aggregated measures include zero in their axis by default, dimensions don't
    includeZero: boolean;
}

// One row (or column) of panes per header tuple and slot. Concatenated measures each get a
// slot. A dual axis puts two pills in one slot.
export interface AxisSlot {
    pills: AxisPill[];
    // Dual axis only: both axes share one range
    synchronized: boolean;
}

export interface ShelfLayout {
    // Printable algebra, like "Region × SUM(Sales)"
    algebra: string;
    headers: HeaderLevel[];
    axes: AxisSlot[];
}

export interface EncodingRef {
    pill: Id;
    column: string;
    caption: string;
    kind: Kind;
}

export type ResolvedMarkType = Exclude<MarkType, 'auto'>;

export interface LayerLayout {
    id: Id;
    markType: ResolvedMarkType;
    // True when the spec said Automatic and markType was picked by the rule
    automatic: boolean;
    stacked: boolean;
    encodings: {
        color?: EncodingRef;
        size?: EncodingRef;
        shape?: EncodingRef;
        path?: EncodingRef;
        angle?: EncodingRef;
        label: EncodingRef[];
        detail: EncodingRef[];
        tooltip: EncodingRef[];
    };
}

export interface PaneLayout {
    columns: ShelfLayout;
    rows: ShelfLayout;
    // Pages split the result into one grid per member (a hidden third axis)
    pages: HeaderLevel[];
    layers: LayerLayout[];
    // Set when Measure Names or Measure Values is in the view
    measureValues?: MeasureValuesMember[];
}

// ---------------------------------------------------------------------------------------
// compile()
// ---------------------------------------------------------------------------------------

export interface CompileOptions {
    // DuckDB relation to read from. Defaults to the data source view "dsv_<id>" (#12).
    source?: string;
    // Today, as an ISO date or datetime, for relative date filters. Passed in, so compile
    // stays pure and tests don't depend on the clock.
    now?: string;
    // The workbook's parameters: calcs read their current values as constants (#22), and
    // filters read them for Top N, range bounds and anchors (#21)
    parameters?: Parameter[];
}

export type CompileResult =
    | {
          ok: true;
          // Null when the sheet has nothing to query (no pills at all)
          sql: string | null;
          paneLayout: PaneLayout;
          plan: QueryPlan;
          // Warnings only. Errors make the result not ok.
          diagnostics: Diagnostic[];
      }
    | { ok: false; diagnostics: Diagnostic[] };

// ---------------------------------------------------------------------------------------
// assemble(): the pane grid filled with data
// ---------------------------------------------------------------------------------------

// One result row, keyed by column name. Dates are ISO strings, like the spec's Scalar.
export type Row = Record<string, Scalar>;

// A header cell. start and span count pane lines (rows or columns of panes).
export interface HeaderNode {
    value: Scalar;
    level: number;
    start: number;
    span: number;
    children: HeaderNode[];
}

// One row (or column) of panes: a header tuple, plus the axis slot it shows
export interface PaneLine {
    tuple: Scalar[];
    // Index into ShelfLayout.axes. Undefined when the shelf has no axis.
    slot?: number;
}

export interface Axis {
    // "x:p3" or "y:p2"
    id: string;
    orientation: 'x' | 'y';
    pill: Id;
    column: string;
    caption: string;
    // Dual axis: the second pill's axis is drawn on the other side
    side: 'primary' | 'secondary';
    // Uniform across every pane of the view (and every page), so pages don't jump
    domain: [number, number] | [string, string] | null;
}

export interface Pane {
    row: number;
    col: number;
    // Indexes into PaneGrid.marks
    marks: number[];
    xAxes: string[];
    yAxes: string[];
}

export interface PaneGrid {
    // Members of the page levels, in order. One empty tuple when there are no Pages.
    pages: Scalar[][];
    page: number;
    // The marks of this page, after the Measure Values unpivot
    marks: Row[];
    rowHeaders: HeaderNode[];
    colHeaders: HeaderNode[];
    rows: PaneLine[];
    cols: PaneLine[];
    panes: Pane[];
    axes: Axis[];
    warnings: Diagnostic[];
}
