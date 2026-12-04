// The shapes the action engine works with. Plain data, no React and no DOM, so the editor
// (src/ui/dashboard) and the read-only viewer (#30) feed it the same way.
import type {
    Action,
    Aggregation,
    DataType,
    DateOption,
    DatePart,
    FieldId,
    Id,
    Scalar,
    Workbook,
} from '../../spec/index.ts';

// A mark's key, as the renderer has it: the tuple of its dimension values. Kept here as a
// plain alias so the engine doesn't import the renderer.
export type MarkKey = Scalar[];

// One column of the source view's marks: a dimension (field + how its dates are cut) or an
// aggregated measure
export interface MarkField {
    field: FieldId;
    date?: DateOption;
    role: 'dimension' | 'measure';
    aggregation?: Aggregation;
    dataType: DataType;
}

// One mark: its key (to find it again on the chart) and its values, one per field
export interface ActionMark {
    key: MarkKey;
    values: Scalar[];
}

// What the user did on a sheet's marks. No marks means the selection was cleared (a click
// on empty space, Escape) or the pointer left the marks.
export interface ActionEvent {
    kind: 'select' | 'hover' | 'menu';
    dashboardId: Id;
    // The source sheet
    sheetId: Id;
    // The columns of the source view, also on a clear, so "exclude all" knows its fields
    fields: MarkField[];
    marks: ActionMark[];
    // Menu only: the one action the user picked
    actionId?: Id;
}

// Marks on a target that stand out: those whose values on `fields` equal one of `tuples`.
// With `part`, date fields compare on that date part only (Dates and times highlighting).
export interface HighlightMatch {
    fields: { field: FieldId; date?: DateOption; dataType: DataType }[];
    tuples: Scalar[][];
    part?: DatePart;
}

// Highlight state per target sheet: every match from every highlight action that is on
export type HighlightState = ReadonlyMap<Id, readonly HighlightMatch[]>;

export interface HighlightChange {
    actionId: Id;
    targets: Id[];
    // Null turns the action's highlight off
    match: HighlightMatch | null;
}

export type UrlTarget = Extract<Action, { kind: 'url' }>['target'];

export interface UrlOpen {
    actionId: Id;
    href: string;
    target: UrlTarget;
}

// What running the actions for one event comes to
export interface ActionOutcome {
    // The workbook after the parameter, set and filter actions. The very same object when
    // nothing in the spec changed.
    workbook: Workbook;
    // For the undo history: "Filter by Sales by region"
    label: string;
    // Actions that changed the workbook, in the order they ran
    changed: Id[];
    highlights: HighlightChange[];
    // A sheet or dashboard to show (go to sheet, or a filter whose targets live elsewhere)
    navigate?: Id;
    urls: UrlOpen[];
}
