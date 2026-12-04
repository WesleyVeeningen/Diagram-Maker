// Low-level pill edits on one sheet: map, insert and tidy up. Used by the public helpers.
import type { Id } from '../common.ts';
import type { DataSource } from '../dataSource.ts';
import { resolvePill, type PillLocation } from '../resolve.ts';
import type { Encodings, EncodingName, MarksLayer, Pill, Sheet } from '../sheet.ts';
import { omit, SpecError } from './internal.ts';

// Where to put a pill. Without an index it goes at the end. Without a layerId it goes on the
// first Marks card.
export type ShelfTarget =
    | { shelf: 'columns' | 'rows' | 'pages' | 'measureValues'; index?: number }
    | { shelf: 'marks'; encoding: EncodingName; layerId?: Id; index?: number };

const singleEncodings = ['color', 'size', 'shape', 'path', 'angle'] as const;
const listEncodings = ['label', 'detail', 'tooltip'] as const;

export function isSingleEncoding(encoding: EncodingName): boolean {
    return (singleEncodings as readonly string[]).includes(encoding);
}

type PillUpdate = (pill: Pill, location: PillLocation) => Pill | null;

// Map over one list of pills. null removes the pill. Same array back if nothing changed.
function mapList(list: Pill[], update: PillUpdate, locate: (index: number) => PillLocation) {
    let changed = false;
    const result: Pill[] = [];
    list.forEach((pill, index) => {
        const next = update(pill, locate(index));
        if (next !== pill) changed = true;
        if (next) result.push(next);
    });
    return changed ? result : list;
}

function mapLayer(layer: MarksLayer, update: PillUpdate): MarksLayer {
    const encodings: Encodings = { ...layer.encodings };
    let changed = false;

    for (const encoding of singleEncodings) {
        const pill = layer.encodings[encoding];
        if (!pill) continue;
        const next = update(pill, { shelf: 'marks', layerId: layer.id, encoding, index: 0 });
        if (next === pill) continue;
        changed = true;
        if (next) encodings[encoding] = next;
        else delete encodings[encoding];
    }
    for (const encoding of listEncodings) {
        const list = layer.encodings[encoding];
        const next = mapList(list, update, (index) => ({
            shelf: 'marks',
            layerId: layer.id,
            encoding,
            index,
        }));
        if (next === list) continue;
        changed = true;
        encodings[encoding] = next;
    }
    return changed ? { ...layer, encodings } : layer;
}

// Run `update` on every pill of the sheet. Returns the same sheet if nothing changed.
export function mapPills(sheet: Sheet, update: PillUpdate): Sheet {
    const columns = mapList(sheet.columns, update, (index) => ({ shelf: 'columns', index }));
    const rows = mapList(sheet.rows, update, (index) => ({ shelf: 'rows', index }));
    const pages = mapList(sheet.pages, update, (index) => ({ shelf: 'pages', index }));
    const measureValues = mapList(sheet.measureValues, update, (index) => ({
        shelf: 'measureValues',
        index,
    }));
    let layersChanged = false;
    const layers = sheet.layers.map((layer) => {
        const next = mapLayer(layer, update);
        if (next !== layer) layersChanged = true;
        return next;
    });

    const unchanged =
        columns === sheet.columns &&
        rows === sheet.rows &&
        pages === sheet.pages &&
        measureValues === sheet.measureValues &&
        !layersChanged;
    if (unchanged) return sheet;
    return {
        ...sheet,
        columns,
        rows,
        pages,
        measureValues,
        layers: layersChanged ? layers : sheet.layers,
    };
}

export function updatePill(sheet: Sheet, pillId: Id, update: (pill: Pill) => Pill): Sheet {
    return mapPills(sheet, (pill) => (pill.id === pillId ? update(pill) : pill));
}

export function removePillById(sheet: Sheet, pillId: Id): Sheet {
    return mapPills(sheet, (pill) => (pill.id === pillId ? null : pill));
}

function insertAt<T>(list: T[], item: T, index: number | undefined): T[] {
    const at = index === undefined ? list.length : Math.max(0, Math.min(index, list.length));
    return [...list.slice(0, at), item, ...list.slice(at)];
}

// Put a pill at a target. A single-slot encoding (color, size, ...) replaces what was there.
export function insertPill(sheet: Sheet, pill: Pill, target: ShelfTarget): Sheet {
    if (target.shelf !== 'marks') {
        return { ...sheet, [target.shelf]: insertAt(sheet[target.shelf], pill, target.index) };
    }

    const layerId = target.layerId ?? sheet.layers[0].id;
    const layer = sheet.layers.find((l) => l.id === layerId);
    if (!layer) throw new SpecError(`Unknown marks layer "${layerId}" on sheet "${sheet.id}"`);

    const encodings: Encodings = { ...layer.encodings };
    const { encoding } = target;
    if (encoding === 'label' || encoding === 'detail' || encoding === 'tooltip') {
        encodings[encoding] = insertAt(layer.encodings[encoding], pill, target.index);
    } else {
        encodings[encoding] = pill;
    }
    const layers = sheet.layers.map((l) => (l.id === layerId ? { ...l, encodings } : l));
    return { ...sheet, layers };
}

// Keep a sheet consistent after pills moved or disappeared:
// - a per-measure Marks card whose measure left Rows/Columns goes away
// - dual axis only stays on a continuous pill right after another continuous pill
export function cleanUpSheet(sheet: Sheet, dataSource: DataSource): Sheet {
    const isContinuous = (pill: Pill | undefined) =>
        pill !== undefined && resolvePill(pill, dataSource)?.kind === 'continuous';

    const cleaned = mapPills(sheet, (pill, location) => {
        if (!pill.dualAxis) return pill;
        if (location.shelf === 'rows' || location.shelf === 'columns') {
            const previous = sheet[location.shelf][location.index - 1];
            if (isContinuous(previous) && isContinuous(pill)) return pill;
        }
        return omit(pill, 'dualAxis');
    });

    const onAxisShelf = new Set([...sheet.rows, ...sheet.columns].map((pill) => pill.id));
    const layers = cleaned.layers.filter(
        (layer, index) => index === 0 || !layer.pillId || onAxisShelf.has(layer.pillId),
    );
    return layers.length === cleaned.layers.length ? cleaned : { ...cleaned, layers };
}
