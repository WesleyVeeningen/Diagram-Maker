// What the pill menu and the table calc dialog offer: the quick table calcs with their
// defaults, the "compute using" choices, and the dimensions of a sheet that Specific
// Dimensions can pick from. No React here.
import { checkFormula } from '../../calc/index.ts';
import {
    MEASURE_NAMES,
    resolvePill,
    setTableCalc,
    sheetPills,
    type Addressing,
    type DataSource,
    type DimRef,
    type Field,
    type Id,
    type LayoutAddressing,
    type Parameter,
    type Pill,
    type QuickTableCalc,
    type Sheet,
    type TableCalc,
} from '../../spec/index.ts';
import { pillText, pillTitle } from '../labels.ts';
import type { Command } from '../store/editorStore.ts';

export type QuickType = QuickTableCalc['type'];

// The quick table calcs in menu order, each with the settings it starts with
export const quickCalcs: { type: QuickType; label: string; quick: QuickTableCalc }[] = [
    {
        type: 'runningTotal',
        label: 'Running total',
        quick: { type: 'runningTotal', aggregation: 'sum' },
    },
    { type: 'percentOfTotal', label: 'Percent of total', quick: { type: 'percentOfTotal' } },
    {
        type: 'difference',
        label: 'Difference',
        quick: { type: 'difference', relativeTo: 'previous' },
    },
    {
        type: 'percentDifference',
        label: 'Percent difference',
        quick: { type: 'percentDifference', relativeTo: 'previous' },
    },
    {
        type: 'rank',
        label: 'Rank',
        quick: { type: 'rank', direction: 'desc', variant: 'competition' },
    },
    { type: 'percentile', label: 'Percentile', quick: { type: 'percentile', direction: 'asc' } },
    {
        type: 'movingCalc',
        label: 'Moving average',
        quick: {
            type: 'movingCalc',
            aggregation: 'avg',
            previous: 2,
            next: 0,
            includeCurrent: true,
        },
    },
];

export const quickLabel = (type: QuickType) =>
    quickCalcs.find((calc) => calc.type === type)?.label ?? type;

// "Compute using" in dialog order
export const layoutAddressings: { using: LayoutAddressing; label: string }[] = [
    { using: 'tableAcross', label: 'Table (across)' },
    { using: 'tableDown', label: 'Table (down)' },
    { using: 'tableAcrossThenDown', label: 'Table (across then down)' },
    { using: 'tableDownThenAcross', label: 'Table (down then across)' },
    { using: 'paneAcross', label: 'Pane (across)' },
    { using: 'paneDown', label: 'Pane (down)' },
    { using: 'paneAcrossThenDown', label: 'Pane (across then down)' },
    { using: 'paneDownThenAcross', label: 'Pane (down then across)' },
    { using: 'cell', label: 'Cell' },
];

// A dimension of the sheet that a table calc can address, with its pill label
export interface SheetDimension {
    ref: DimRef;
    label: string;
    place: 'columns' | 'rows' | 'pages' | 'marks';
}

const sameRef = (a: DimRef, b: DimRef) =>
    a.field === b.field && JSON.stringify(a.date ?? null) === JSON.stringify(b.date ?? null);

// Every dimension pill of the sheet once, in view order: Columns, Rows, Pages, Marks card.
// Measure Names isn't one (table calcs run per measure).
export function sheetDimensions(sheet: Sheet, dataSource: DataSource): SheetDimension[] {
    const dimensions: SheetDimension[] = [];
    const order = { columns: 0, rows: 1, pages: 2, measureValues: 3, marks: 3 };
    const located = sheetPills(sheet).sort(
        (a, b) => order[a.location.shelf] - order[b.location.shelf],
    );
    for (const { pill, location } of located) {
        if (pill.field === MEASURE_NAMES || location.shelf === 'measureValues') continue;
        if (location.shelf === 'marks' && location.encoding === 'tooltip') continue;
        if (resolvePill(pill, dataSource)?.role !== 'dimension') continue;
        const ref: DimRef = pill.date
            ? { field: pill.field, date: pill.date }
            : { field: pill.field };
        if (dimensions.some((dimension) => sameRef(dimension.ref, ref))) continue;
        const place = location.shelf === 'marks' ? 'marks' : location.shelf;
        dimensions.push({ ref, label: pillTitle(pillText(pill, dataSource)), place });
    }
    return dimensions;
}

// A new table calc runs Table (across), or Table (down) when nothing is across and
// something is down, so months on Rows get a running total down the months
export function defaultCompute(sheet: Sheet, dataSource: DataSource): Addressing {
    const places = sheetDimensions(sheet, dataSource).map((dimension) => dimension.place);
    const across = places.includes('columns');
    const down = places.includes('rows');
    return { using: !across && down ? 'tableDown' : 'tableAcross' };
}

// True when the field is a calculated field that uses table calc functions
export function isTableCalcField(
    field: Field | undefined,
    dataSource: DataSource,
    parameters: Parameter[],
): boolean {
    if (field?.source !== 'calc') return false;
    const checked = checkFormula(field.formula, {
        fields: dataSource.fields,
        parameters,
        fieldId: field.id,
    });
    return checked.level === 'tableCalc';
}

// The table calc a quick calc menu item sets: the pill keeps its compute using, a new one
// gets the default
export function quickTableCalc(
    pill: Pill,
    quick: QuickTableCalc,
    sheet: Sheet,
    dataSource: DataSource,
): TableCalc {
    const compute = pill.tableCalc?.compute ?? defaultCompute(sheet, dataSource);
    return { ...pill.tableCalc, quick, compute };
}

export function tableCalcCommand(
    sheetId: Id,
    pillId: Id,
    title: string,
    tableCalc: TableCalc | undefined,
    label?: string,
): Command {
    return {
        label:
            label ??
            (tableCalc
                ? `Edit table calculation on ${title}`
                : `Clear table calculation on ${title}`),
        apply: (wb) => setTableCalc(wb, sheetId, pillId, tableCalc),
    };
}
