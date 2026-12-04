// Putting fields on shelves and the Marks card, moving and removing them, swapping, and
// drilling through hierarchies.
import type { Aggregation, DateOption, DateTrunc, FieldId, Id, Kind, Role } from '../common.ts';
import type { DataSource, Field } from '../dataSource.ts';
import { nextId, sheetIds } from '../ids.ts';
import { isDateType, isGeneratedField, MEASURE_VALUES, type PillLocation } from '../resolve.ts';
import type { Pill, Sheet } from '../sheet.ts';
import type { Workbook } from '../workbook.ts';
import {
    getField,
    getPill,
    getSheet,
    getSheetDataSource,
    omit,
    SpecError,
    updateSheet,
} from './internal.ts';
import {
    cleanUpSheet,
    insertPill,
    isSingleEncoding,
    removePillById,
    type ShelfTarget,
} from './pillOps.ts';

// Optional settings for the new pill. Anything left out gets the field's default.
export interface NewPill {
    id?: Id;
    role?: Role;
    kind?: Kind;
    aggregation?: Aggregation;
    date?: DateOption;
}

// Build the pill a drop creates. Measures get their aggregation written down at drop time,
// so later changes to the field's default don't change existing views. Dates come in as
// the discrete YEAR part, like a fresh date drop.
function buildPill(field: Field | undefined, fieldId: FieldId, id: Id, options: NewPill): Pill {
    const pill: Pill = { id, field: fieldId };
    if (!field) return pill;

    const role = options.role ?? field.role;
    if (options.role && options.role !== field.role) pill.role = options.role;
    if (options.kind) pill.kind = options.kind;
    if (role === 'measure') {
        pill.aggregation = options.aggregation ?? field.defaultAggregation;
    } else if (isDateType(field.dataType)) {
        pill.date = options.date ?? { mode: 'part', part: 'year' };
    }
    return pill;
}

// Drop a field from the data pane onto a shelf or the Marks card.
// Single-slot encodings (color, size, shape, path, angle) replace their current pill.
// View rules (shape takes discrete pills only, ...) are checked by canDrop in src/ui and by
// validate(), not here.
export function addFieldToShelf(
    workbook: Workbook,
    sheetId: Id,
    fieldId: FieldId,
    target: ShelfTarget,
    options: NewPill = {},
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const dataSource = getSheetDataSource(workbook, sheet);
    const field = isGeneratedField(fieldId) ? undefined : getField(dataSource, fieldId);

    const taken = sheetIds(sheet);
    const id = options.id ?? nextId('p', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used on "${sheetId}"`);

    let pill = buildPill(field, fieldId, id, options);
    // Everything on the Measure Values card is a measure
    if (target.shelf === 'measureValues' && field && !pill.aggregation) {
        pill = buildPill(field, fieldId, id, { ...options, role: 'measure' });
    }
    if (target.shelf === 'measureValues' && fieldId === MEASURE_VALUES) {
        throw new SpecError('Measure Values cannot go on its own card');
    }

    return updateSheet(workbook, sheetId, (s) =>
        cleanUpSheet(insertPill(s, pill, target), dataSource),
    );
}

// Remove a pill (by pill id) from wherever it is on the sheet
export function removeField(workbook: Workbook, sheetId: Id, pillId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    getPill(sheet, pillId);
    const dataSource = getSheetDataSource(workbook, sheet);
    return updateSheet(workbook, sheetId, (s) =>
        cleanUpSheet(removePillById(s, pillId), dataSource),
    );
}

function sameTarget(location: PillLocation, target: ShelfTarget, sheet: Sheet): boolean {
    if (location.shelf !== target.shelf) return false;
    if (location.shelf === 'marks' && target.shelf === 'marks') {
        const layerId = target.layerId ?? sheet.layers[0].id;
        if (location.layerId !== layerId || location.encoding !== target.encoding) return false;
        if (isSingleEncoding(location.encoding)) return true;
    }
    return target.index === undefined ? false : location.index === target.index;
}

// Move a pill to another place (or another position on the same shelf). It keeps its id and
// settings. `target.index` is the position in the list after the pill was taken out.
// Moving a pill breaks its dual axis.
export function moveField(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    target: ShelfTarget,
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const { pill, location } = getPill(sheet, pillId);
    if (sameTarget(location, target, sheet)) return workbook;
    if (target.shelf === 'measureValues' && pill.field === MEASURE_VALUES) {
        throw new SpecError('Measure Values cannot go on its own card');
    }

    const dataSource = getSheetDataSource(workbook, sheet);
    const moved = omit(pill, 'dualAxis');
    return updateSheet(workbook, sheetId, (s) =>
        cleanUpSheet(insertPill(removePillById(s, pillId), moved, target), dataSource),
    );
}

// Swap the Rows and Columns shelves (and their Show Empty settings)
export function swapRowsColumns(workbook: Workbook, sheetId: Id): Workbook {
    return updateSheet(workbook, sheetId, (sheet) => {
        if (sheet.rows.length === 0 && sheet.columns.length === 0) return sheet;
        return {
            ...sheet,
            rows: sheet.columns,
            columns: sheet.rows,
            options: {
                ...sheet.options,
                showEmptyRows: sheet.options.showEmptyColumns,
                showEmptyColumns: sheet.options.showEmptyRows,
            },
        };
    });
}

// The built-in date hierarchy. Week and weekday sit outside it.
const dateLevels: DateTrunc[] = ['year', 'quarter', 'month', 'day', 'hour', 'minute', 'second'];

function dateLevelOf(date: DateOption): DateTrunc | undefined {
    if (date.mode === 'trunc') return date.level;
    if (date.mode === 'part' && date.part !== 'weekday') return date.part;
    return undefined;
}

function withDateLevel(date: DateOption, level: DateTrunc): DateOption {
    if (date.mode === 'trunc') return { mode: 'trunc', level };
    return { mode: 'part', part: level };
}

// Depth of a pill in its drill path, or undefined when it isn't in one.
// Dates use the date hierarchy, other fields the data source's hierarchies.
function drillDepth(
    pill: Pill,
    dataSource: DataSource,
): { path: string; depth: number } | undefined {
    if (pill.date) {
        const level = dateLevelOf(pill.date);
        if (!level) return undefined;
        return { path: `date:${pill.field}:${pill.date.mode}`, depth: dateLevels.indexOf(level) };
    }
    const hierarchy = dataSource.hierarchies.find((h) => h.levels.includes(pill.field));
    if (!hierarchy) return undefined;
    return { path: `hierarchy:${hierarchy.id}`, depth: hierarchy.levels.indexOf(pill.field) };
}

// The list of pills a location belongs to (a shelf or a list encoding)
function listAt(sheet: Sheet, location: PillLocation): Pill[] {
    if (location.shelf !== 'marks') return sheet[location.shelf];
    const { encoding } = location;
    if (encoding !== 'label' && encoding !== 'detail' && encoding !== 'tooltip') {
        throw new SpecError('Drilling only works on shelves and on Label, Detail and Tooltip');
    }
    const layer = sheet.layers.find((l) => l.id === location.layerId);
    return layer ? layer.encodings[encoding] : [];
}

function targetFor(location: PillLocation, index: number): ShelfTarget {
    if (location.shelf === 'marks') {
        return { shelf: 'marks', layerId: location.layerId, encoding: location.encoding, index };
    }
    return { shelf: location.shelf, index };
}

// Drill down: add the next level of the pill's hierarchy right after it, on the same shelf.
// For dates: YEAR -> QUARTER -> MONTH -> DAY (-> HOUR -> MINUTE -> SECOND for datetimes).
// Nothing happens when the next level is already there.
export function drillDown(workbook: Workbook, sheetId: Id, pillId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const dataSource = getSheetDataSource(workbook, sheet);
    const { pill, location } = getPill(sheet, pillId);
    const list = listAt(sheet, location);
    const id = nextId('p', sheetIds(sheet));

    let next: Pill;
    if (pill.date) {
        const level = dateLevelOf(pill.date);
        const field = getField(dataSource, pill.field);
        const lastLevel = field.dataType === 'datetime' ? 'second' : 'day';
        if (!level || level === lastLevel)
            throw new SpecError('This date level has no level below it');
        const nextLevel = dateLevels[dateLevels.indexOf(level) + 1];
        next = { id, field: pill.field, date: withDateLevel(pill.date, nextLevel) };
    } else {
        const hierarchy = dataSource.hierarchies.find((h) => h.levels.includes(pill.field));
        const depth = hierarchy ? hierarchy.levels.indexOf(pill.field) : -1;
        if (!hierarchy || depth === hierarchy.levels.length - 1) {
            throw new SpecError(`Field "${pill.field}" has no level below it`);
        }
        next = { id, field: hierarchy.levels[depth + 1] };
        const nextField = getField(dataSource, next.field);
        if (isDateType(nextField.dataType)) next.date = { mode: 'part', part: 'year' };
    }

    // Already drilled down
    const following = list[location.index + 1];
    if (following && following.field === next.field && sameDate(following.date, next.date)) {
        return workbook;
    }

    return updateSheet(workbook, sheetId, (s) =>
        insertPill(s, next, targetFor(location, location.index + 1)),
    );
}

function sameDate(a: DateOption | undefined, b: DateOption | undefined): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

// Drill up: remove the deeper levels of the same hierarchy that follow this pill on its shelf
export function drillUp(workbook: Workbook, sheetId: Id, pillId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const dataSource = getSheetDataSource(workbook, sheet);
    const { pill, location } = getPill(sheet, pillId);
    const list = listAt(sheet, location);
    const own = drillDepth(pill, dataSource);
    if (!own) throw new SpecError(`Pill "${pillId}" is not part of a hierarchy`);

    // Collect the run of deeper levels right after the pill
    const deeper: Id[] = [];
    for (const candidate of list.slice(location.index + 1)) {
        const depth = drillDepth(candidate, dataSource);
        if (!depth || depth.path !== own.path || depth.depth <= own.depth) break;
        if (candidate.date && candidate.field !== pill.field) break;
        deeper.push(candidate.id);
    }
    if (deeper.length === 0) return workbook;

    return updateSheet(workbook, sheetId, (s) =>
        cleanUpSheet(
            deeper.reduce((current, id) => removePillById(current, id), s),
            dataSource,
        ),
    );
}
