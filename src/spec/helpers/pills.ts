// Changing one pill: aggregation, role, discrete/continuous, date option, sort, table calc,
// dual axis, hidden members.
import type { Aggregation, DateOption, Id, Role, Scalar } from '../common.ts';
import type { DataSource, Field } from '../dataSource.ts';
import {
    canBeContinuous,
    defaultKind,
    isDateType,
    isGeneratedField,
    resolvePill,
} from '../resolve.ts';
import type { Pill, Sheet, Sort } from '../sheet.ts';
import type { TableCalc } from '../tableCalc.ts';
import type { Workbook } from '../workbook.ts';
import {
    getField,
    getPill,
    getSheet,
    getSheetDataSource,
    omit,
    SpecError,
    updateSheet,
    withoutUndefined,
} from './internal.ts';
import { cleanUpSheet, updatePill } from './pillOps.ts';

interface PillContext {
    sheet: Sheet;
    dataSource: DataSource;
    pill: Pill;
    field: Field;
}

// Look up the pill and its (stored) field. Measure Names / Measure Values have no settings
// to change, so they are refused here.
function pillContext(workbook: Workbook, sheetId: Id, pillId: Id): PillContext {
    const sheet = getSheet(workbook, sheetId);
    const dataSource = getSheetDataSource(workbook, sheet);
    const { pill } = getPill(sheet, pillId);
    if (isGeneratedField(pill.field)) {
        throw new SpecError('Measure Names and Measure Values have no settings to change');
    }
    return { sheet, dataSource, pill, field: getField(dataSource, pill.field) };
}

// Replace one pill and tidy the sheet. Same workbook back if the pill didn't change.
function changePill(
    workbook: Workbook,
    context: PillContext,
    update: (pill: Pill) => Pill,
): Workbook {
    return updateSheet(workbook, context.sheet.id, (sheet) => {
        const next = updatePill(sheet, context.pill.id, update);
        return next === sheet ? sheet : cleanUpSheet(next, context.dataSource);
    });
}

function sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

// Turn a pill into a measure or a dimension, like "Measure > Sum" or "Dimension" on the
// pill menu. Settings that only make sense for the other role are dropped, and the kind
// goes back to the default for the new role.
function withRole(pill: Pill, field: Field, role: Role, aggregation?: Aggregation): Pill {
    const base = omit(pill, 'role', 'kind', 'aggregation', 'date', 'tableCalc', 'dualAxis');
    const roleOverride = role === field.role ? undefined : role;

    if (role === 'measure') {
        const kept = omit(base, 'sort', 'subtotals', 'hiddenValues');
        return withoutUndefined({
            ...kept,
            role: roleOverride,
            aggregation: aggregation ?? pill.aggregation ?? field.defaultAggregation,
            tableCalc: pill.tableCalc,
            dualAxis: pill.dualAxis,
        });
    }
    const date: DateOption | undefined = isDateType(field.dataType)
        ? (pill.date ?? { mode: 'part', part: 'year' })
        : undefined;
    return withoutUndefined({ ...base, role: roleOverride, date });
}

// Pick an aggregation. On a dimension pill this also turns it into a measure.
export function setAggregation(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    aggregation: Aggregation,
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    const resolved = resolvePill(context.pill, context.dataSource);
    if (resolved?.role === 'measure') {
        if (resolved.aggregation === aggregation) return workbook;
        return changePill(workbook, context, (pill) => ({ ...pill, aggregation }));
    }
    return changePill(workbook, context, (pill) =>
        withRole(pill, context.field, 'measure', aggregation),
    );
}

// Convert a pill to dimension or measure for this view only
export function setPillRole(workbook: Workbook, sheetId: Id, pillId: Id, role: Role): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    if (resolvePill(context.pill, context.dataSource)?.role === role) return workbook;
    return changePill(workbook, context, (pill) => withRole(pill, context.field, role));
}

// The Discrete / Continuous switch. On a date pill it switches between the date part and
// the date value at the same level (YEAR part <-> YEAR truncation), the way the date pill
// menu does. Weekday has no truncation, so it only flips the kind.
export function toggleDiscreteContinuous(workbook: Workbook, sheetId: Id, pillId: Id): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    const { pill, field } = context;
    const resolved = resolvePill(pill, context.dataSource)!;
    const wanted = resolved.kind === 'discrete' ? 'continuous' : 'discrete';
    if (wanted === 'continuous' && !canBeContinuous(field.dataType, resolved.aggregation)) {
        throw new SpecError(`A ${field.dataType} field can only be discrete`);
    }

    let next: Pill = omit(pill, 'kind');
    const date = pill.date;
    if (date && date.mode === 'part' && date.part !== 'weekday' && wanted === 'continuous') {
        next = { ...next, date: { mode: 'trunc', level: date.part } };
    } else if (date && date.mode === 'trunc' && wanted === 'discrete') {
        next = { ...next, date: { mode: 'part', part: date.level } };
    }
    if (defaultKind(next, field) !== wanted) next = { ...next, kind: wanted };
    return changePill(workbook, context, () => next);
}

// Pick a date part or truncation for a date pill
export function setDateOption(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    date: DateOption,
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    if (!isDateType(context.field.dataType)) {
        throw new SpecError(`Field "${context.field.id}" is not a date`);
    }
    if (sameJson(context.pill.date, date) && !context.pill.kind) return workbook;
    return changePill(workbook, context, (pill) => ({ ...omit(pill, 'kind'), date }));
}

// Set or clear (undefined) how a dimension pill sorts its members
export function setSort(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    sort: Sort | undefined,
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    if (sameJson(context.pill.sort, sort)) return workbook;
    return changePill(workbook, context, (pill) => (sort ? { ...pill, sort } : omit(pill, 'sort')));
}

// Set or clear (undefined) a table calc on a measure pill
export function setTableCalc(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    tableCalc: TableCalc | undefined,
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    if (tableCalc && resolvePill(context.pill, context.dataSource)?.role !== 'measure') {
        throw new SpecError('Table calculations only apply to measures');
    }
    if (sameJson(context.pill.tableCalc, tableCalc)) return workbook;
    return changePill(workbook, context, (pill) =>
        tableCalc ? { ...pill, tableCalc } : omit(pill, 'tableCalc'),
    );
}

// Turn dual axis on or off for a continuous pill on Rows/Columns. It shares the pane with
// the continuous pill right before it on the same shelf.
export function setDualAxis(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    on: boolean,
    synchronized = false,
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    const { location } = getPill(context.sheet, pillId);

    if (!on) {
        if (!context.pill.dualAxis) return workbook;
        return changePill(workbook, context, (pill) => omit(pill, 'dualAxis'));
    }

    if (location.shelf !== 'rows' && location.shelf !== 'columns') {
        throw new SpecError('Dual axis needs a pill on Rows or Columns');
    }
    const previous = context.sheet[location.shelf][location.index - 1];
    const isContinuous = (pill: Pill | undefined) =>
        pill !== undefined && resolvePill(pill, context.dataSource)?.kind === 'continuous';
    if (!isContinuous(previous) || !isContinuous(context.pill)) {
        throw new SpecError('Dual axis needs two continuous pills next to each other');
    }
    if (context.pill.dualAxis?.synchronized === synchronized) return workbook;
    return changePill(workbook, context, (pill) => ({ ...pill, dualAxis: { synchronized } }));
}

// "Hide" members of a dimension pill (render only, not a filter). An empty list clears it.
export function setHiddenValues(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    values: Scalar[],
): Workbook {
    const context = pillContext(workbook, sheetId, pillId);
    if (sameJson(context.pill.hiddenValues ?? [], values)) return workbook;
    return changePill(workbook, context, (pill) =>
        values.length > 0 ? { ...pill, hiddenValues: values } : omit(pill, 'hiddenValues'),
    );
}
