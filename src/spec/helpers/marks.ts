// The Marks card and sheet-wide settings: mark type, per-measure cards, options, totals and
// analytics items.
import type { Id } from '../common.ts';
import type { AnalyticsItem } from '../analytics.ts';
import { nextId, sheetIds } from '../ids.ts';
import type { MarkType, MarksLayer, Pill, SheetOptions, Totals } from '../sheet.ts';
import type { Workbook } from '../workbook.ts';
import { getPill, getSheet, SpecError, updateSheet, type WithOptionalId } from './internal.ts';

// Change the mark type of one Marks card (the first one when no layerId is given)
export function setMarkType(
    workbook: Workbook,
    sheetId: Id,
    markType: MarkType,
    layerId?: Id,
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const id = layerId ?? sheet.layers[0].id;
    const layer = sheet.layers.find((l) => l.id === id);
    if (!layer) throw new SpecError(`Unknown marks layer "${id}" on sheet "${sheetId}"`);
    if (layer.markType === markType) return workbook;

    return updateSheet(workbook, sheetId, (s) => ({
        ...s,
        layers: s.layers.map((l) => (l.id === id ? { ...l, markType } : l)),
    }));
}

// Give one Rows/Columns measure its own Marks card, starting as a copy of the first card.
// Copied pills get new ids. Does nothing when the measure already has its own card.
export function addMeasureLayer(
    workbook: Workbook,
    sheetId: Id,
    pillId: Id,
    options: { id?: Id } = {},
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const { location } = getPill(sheet, pillId);
    if (location.shelf !== 'rows' && location.shelf !== 'columns') {
        throw new SpecError('Only a measure on Rows or Columns can have its own Marks card');
    }
    if (sheet.layers.some((layer) => layer.pillId === pillId)) return workbook;

    const taken = sheetIds(sheet);
    const layerId = options.id ?? nextId('l', taken);
    if (taken.includes(layerId))
        throw new SpecError(`Id "${layerId}" is already used on "${sheetId}"`);

    // Copy the first card with fresh pill ids
    const base = sheet.layers[0];
    const used = [...taken, layerId];
    const copy = (pill: Pill): Pill => {
        const id = nextId('p', used);
        used.push(id);
        return { ...pill, id };
    };
    const { color, size, shape, path, angle, label, detail, tooltip } = base.encodings;
    const layer: MarksLayer = {
        id: layerId,
        pillId,
        markType: base.markType,
        encodings: {
            ...(color && { color: copy(color) }),
            ...(size && { size: copy(size) }),
            ...(shape && { shape: copy(shape) }),
            ...(path && { path: copy(path) }),
            ...(angle && { angle: copy(angle) }),
            label: label.map(copy),
            detail: detail.map(copy),
            tooltip: tooltip.map(copy),
        },
    };
    return updateSheet(workbook, sheetId, (s) => ({ ...s, layers: [...s.layers, layer] }));
}

// Remove a per-measure Marks card; that measure falls back to the first card
export function removeMeasureLayer(workbook: Workbook, sheetId: Id, layerId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const index = sheet.layers.findIndex((layer) => layer.id === layerId);
    if (index === -1) throw new SpecError(`Unknown marks layer "${layerId}" on sheet "${sheetId}"`);
    if (index === 0) throw new SpecError('The first Marks card cannot be removed');
    return updateSheet(workbook, sheetId, (s) => ({
        ...s,
        layers: s.layers.filter((layer) => layer.id !== layerId),
    }));
}

// Change some sheet options (Show Empty Rows, stacking, aggregate measures)
export function setSheetOptions(
    workbook: Workbook,
    sheetId: Id,
    changes: Partial<SheetOptions>,
): Workbook {
    return updateSheet(workbook, sheetId, (sheet) => {
        const options = { ...sheet.options, ...changes };
        const same = (Object.keys(options) as (keyof SheetOptions)[]).every(
            (key) => options[key] === sheet.options[key],
        );
        return same ? sheet : { ...sheet, options };
    });
}

// Change the grand totals settings
export function setTotals(workbook: Workbook, sheetId: Id, changes: Partial<Totals>): Workbook {
    return updateSheet(workbook, sheetId, (sheet) => {
        const totals = { ...sheet.totals, ...changes };
        const same = (Object.keys(totals) as (keyof Totals)[]).every(
            (key) => totals[key] === sheet.totals[key],
        );
        return same ? sheet : { ...sheet, totals };
    });
}

export function addAnalyticsItem(
    workbook: Workbook,
    sheetId: Id,
    item: WithOptionalId<AnalyticsItem>,
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    const taken = sheetIds(sheet);
    const id = item.id ?? nextId('a', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used on "${sheetId}"`);
    const added = { ...item, id } as AnalyticsItem;
    return updateSheet(workbook, sheetId, (s) => ({ ...s, analytics: [...s.analytics, added] }));
}

export function removeAnalyticsItem(workbook: Workbook, sheetId: Id, itemId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    if (!sheet.analytics.some((item) => item.id === itemId)) {
        throw new SpecError(`Unknown analytics item "${itemId}" on sheet "${sheetId}"`);
    }
    return updateSheet(workbook, sheetId, (s) => ({
        ...s,
        analytics: s.analytics.filter((item) => item.id !== itemId),
    }));
}
