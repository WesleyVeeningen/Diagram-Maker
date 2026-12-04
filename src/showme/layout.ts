// Small steps the chart layouts are built from. Each one calls a spec helper on a scratch
// workbook that holds just the sheet, so every Show Me change is an ordinary user action.
import {
    addAnalyticsItem,
    addFieldToShelf,
    addMeasureLayer,
    drillDown,
    MEASURE_NAMES,
    MEASURE_VALUES,
    nextId,
    removeAnalyticsItem,
    removeField,
    setDualAxis,
    setMarkType,
    setSheetOptions,
    sheetIds,
    sheetPills,
    type AnalyticsItem,
    type Field,
    type Id,
    type MarkType,
    type NewPill,
    type Sheet,
    type ShelfTarget,
    type WithOptionalId,
    type Workbook,
} from '../spec/index.ts';
import { autoMarkType } from './autoMark.ts';
import { scratchWorkbook } from './selection.ts';

// A sheet being rebuilt. `workbook` is replaced after every step.
export interface Draft {
    workbook: Workbook;
    sheetId: Id;
    fields: Field[];
}

export function startDraft(sheet: Sheet, fields: Field[]): Draft {
    return { workbook: scratchWorkbook(sheet, fields), sheetId: sheet.id, fields };
}

export function draftSheet(draft: Draft): Sheet {
    return draft.workbook.sheets[0];
}

// Empty Rows, Columns, Measure Values and the Marks cards, and drop the analytics items
// (they belong to the old axes). Pages, filters and the other options stay.
export function clearView(draft: Draft) {
    for (const item of draftSheet(draft).analytics) {
        draft.workbook = removeAnalyticsItem(draft.workbook, draft.sheetId, item.id);
    }

    // Remove one pill at a time: removing an axis measure also removes its own Marks card
    // and the pills on it
    let next = firstViewPill(draftSheet(draft));
    while (next) {
        draft.workbook = removeField(draft.workbook, draft.sheetId, next);
        next = firstViewPill(draftSheet(draft));
    }

    draft.workbook = setMarkType(draft.workbook, draft.sheetId, 'auto');
    draft.workbook = setSheetOptions(draft.workbook, draft.sheetId, { aggregateMeasures: true });
}

function firstViewPill(sheet: Sheet): Id | undefined {
    return sheetPills(sheet).find((located) => located.location.shelf !== 'pages')?.pill.id;
}

// Put a field somewhere and return the new pill's id
export function put(draft: Draft, fieldId: Id, target: ShelfTarget, options: NewPill = {}): Id {
    const id = nextId('p', sheetIds(draftSheet(draft)));
    draft.workbook = addFieldToShelf(draft.workbook, draft.sheetId, fieldId, target, {
        ...options,
        id,
    });
    return id;
}

// Put each field on the same target, in order
export function putAll(draft: Draft, fields: Field[], target: ShelfTarget): Id[] {
    return fields.map((field) => put(draft, field.id, target));
}

// Measures as Measure Names (on `namesTarget`) and Measure Values (on `valuesTarget`)
export function putMeasureValues(
    draft: Draft,
    measures: Field[],
    namesTarget: ShelfTarget,
    valuesTarget: ShelfTarget,
) {
    put(draft, MEASURE_NAMES, namesTarget);
    put(draft, MEASURE_VALUES, valuesTarget);
    putAll(draft, measures, { shelf: 'measureValues' });
}

// Dimensions as a crosstab: the last one on Columns, the rest on Rows. One goes on Rows.
export function putCrosstab(draft: Draft, dimensions: Field[]) {
    if (dimensions.length === 1) {
        putAll(draft, dimensions, { shelf: 'rows' });
        return;
    }
    putAll(draft, dimensions.slice(0, -1), { shelf: 'rows' });
    putAll(draft, dimensions.slice(-1), { shelf: 'columns' });
}

// The first dimension on Color, the rest on Detail
export function putColorAndDetail(draft: Draft, dimensions: Field[]) {
    const [first, ...rest] = dimensions;
    if (first) put(draft, first.id, { shelf: 'marks', encoding: 'color' });
    putAll(draft, rest, { shelf: 'marks', encoding: 'detail' });
}

export function drill(draft: Draft, pillId: Id) {
    draft.workbook = drillDown(draft.workbook, draft.sheetId, pillId);
}

export function dualAxis(draft: Draft, pillId: Id) {
    draft.workbook = setDualAxis(draft.workbook, draft.sheetId, pillId, true);
}

// Give an axis measure its own Marks card with its own mark type
export function ownCard(draft: Draft, pillId: Id, markType: MarkType) {
    draft.workbook = addMeasureLayer(draft.workbook, draft.sheetId, pillId);
    const layer = draftSheet(draft).layers.find((l) => l.pillId === pillId);
    if (layer) {
        draft.workbook = setMarkType(draft.workbook, draft.sheetId, markType, layer.id);
    }
}

export function analytics(draft: Draft, item: WithOptionalId<AnalyticsItem>) {
    draft.workbook = addAnalyticsItem(draft.workbook, draft.sheetId, item);
}

export function aggregateMeasures(draft: Draft, on: boolean) {
    draft.workbook = setSheetOptions(draft.workbook, draft.sheetId, { aggregateMeasures: on });
}

// Set the first card's mark type. Stays Automatic when Automatic already draws that mark,
// so the view keeps adapting when the user changes it later.
export function mark(draft: Draft, markType: Exclude<MarkType, 'auto'>) {
    const automatic = autoMarkType(draftSheet(draft), draft.fields);
    const wanted = automatic === markType ? 'auto' : markType;
    draft.workbook = setMarkType(draft.workbook, draft.sheetId, wanted);
}
