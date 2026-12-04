// Drop rules: what can be dragged, where it can go, and which spec helper a drop runs.
// Pure functions with no DOM or React, so the UI and the tests share the same rules and the
// drag-and-drop library stays replaceable.
import {
    addFieldToShelf,
    addFilter,
    findField,
    findPill,
    moveField,
    nextId,
    removeField,
    removeFilter,
    resolvePill,
    sheetIds,
    type EncodingName,
    type FieldId,
    type Id,
    type MarkType,
    type NewFilter,
    type Pill,
    type ResolvedPill,
    type Sheet,
    type ShelfTarget,
    type Workbook,
} from '../../spec/index.ts';
import { autoMarkType } from '../../showme/index.ts';
import type { Command } from '../store/editorStore.ts';
import { sheetSource } from '../lookups.ts';
import { encodingLabels, pillText, pillTitle, previewPill } from '../labels.ts';

export type DragItem =
    | { kind: 'field'; fieldId: FieldId }
    | { kind: 'pill'; pillId: Id }
    | { kind: 'filter'; filterId: Id };

export type ShelfName = 'columns' | 'rows' | 'pages';

export type DropTarget =
    | { kind: 'shelf'; shelf: ShelfName }
    | { kind: 'filters' }
    // Without a layerId it is the first Marks card
    | { kind: 'encoding'; encoding: EncodingName; layerId?: Id }
    // Dragging a pill back to the data pane (or off its shelf) takes it out of the view
    | { kind: 'remove' };

// yes: drop adds or moves; replace: drop swaps out the pill already there; no: refused
export type Verdict = 'yes' | 'no' | 'replace';

export const shelfLabels: Record<ShelfName, string> = {
    columns: 'Columns',
    rows: 'Rows',
    pages: 'Pages',
};

// Stable string ids for the drag-and-drop library
export function targetId(target: DropTarget): string {
    if (target.kind === 'shelf') return `shelf:${target.shelf}`;
    if (target.kind === 'encoding') return `encoding:${target.encoding}`;
    return target.kind;
}

// An encoding target on one Marks card. Other targets don't belong to a card.
export function onLayer(target: DropTarget, layerId: Id): DropTarget {
    return target.kind === 'encoding' ? { ...target, layerId } : target;
}

export function targetLabel(target: DropTarget): string {
    if (target.kind === 'shelf') return shelfLabels[target.shelf];
    if (target.kind === 'encoding') return encodingLabels[target.encoding];
    if (target.kind === 'filters') return 'Filters';
    return 'the data pane';
}

// Which encodings the Marks card offers for a mark type
export function encodingsFor(markType: MarkType): EncodingName[] {
    const list: EncodingName[] = ['color', 'size', 'label', 'detail', 'tooltip'];
    if (markType === 'shape') list.splice(2, 0, 'shape');
    if (markType === 'line' || markType === 'polygon') list.push('path');
    if (markType === 'pie') list.splice(2, 0, 'angle');
    return list;
}

// Where a dragged pill sits now, as a drop target and slot. A keyboard drag starts here,
// so the arrow keys step away from the pill's own place. Fields and filters have no home.
export function homeOf(
    item: DragItem,
    sheet: Sheet,
): { targetId: string; slot?: number } | undefined {
    if (item.kind !== 'pill') return undefined;
    const location = findPill(sheet, item.pillId)?.location;
    if (!location || location.shelf === 'measureValues') return undefined;
    if (location.shelf === 'marks') return { targetId: `encoding:${location.encoding}` };
    return { targetId: `shelf:${location.shelf}`, slot: location.index };
}

// The pill as it would land: the pill itself, or the pill a field becomes on drop
function draggedPill(item: DragItem, sheet: Sheet, workbook: Workbook): Pill | undefined {
    if (item.kind === 'pill') return findPill(sheet, item.pillId)?.pill;
    if (item.kind === 'field') {
        const field = findField(sheetSource(workbook, sheet), item.fieldId);
        return field ? previewPill(field) : undefined;
    }
    return undefined;
}

// Can this item be dropped on this target of the sheet?
export function canDrop(
    item: DragItem,
    target: DropTarget,
    sheet: Sheet,
    workbook: Workbook,
): Verdict {
    if (target.kind === 'remove') return item.kind === 'field' ? 'no' : 'yes';
    // Filter cards can only be taken off
    if (item.kind === 'filter') return 'no';

    const pill = draggedPill(item, sheet, workbook);
    const resolved = pill && resolvePill(pill, sheetSource(workbook, sheet));
    if (!pill || !resolved) return 'no';

    if (target.kind === 'shelf') {
        // Pages steps through members, so it needs something discrete
        if (target.shelf === 'pages' && resolved.kind === 'continuous') return 'no';
        return 'yes';
    }
    if (target.kind === 'filters') return resolved.field ? 'yes' : 'no';

    const layer = sheet.layers.find((l) => l.id === target.layerId) ?? sheet.layers[0];
    const { encoding } = target;
    // Automatic shows the encodings of the mark it resolves to (Path for a line, say)
    const markType =
        layer.markType === 'auto'
            ? autoMarkType(sheet, sheetSource(workbook, sheet).fields, layer.id)
            : layer.markType;
    if (!encodingsFor(markType).includes(encoding)) return 'no';
    if (encoding === 'shape' && resolved.kind === 'continuous') return 'no';
    if (encoding === 'label' || encoding === 'detail' || encoding === 'tooltip') return 'yes';
    const current = layer.encodings[encoding];
    return current && current.id !== pill.id ? 'replace' : 'yes';
}

// A filter that keeps everything, like a fresh drop on Filters before its dialog is used.
// The filter dialog itself comes with the filters issue (#20).
function keepAllFilter(pill: Pill, resolved: ResolvedPill): NewFilter {
    if (resolved.role === 'measure') {
        return {
            field: pill.field,
            stage: 'measure',
            aggregation: resolved.aggregation,
            condition: { kind: 'range', includeNull: true },
        };
    }
    const filter: NewFilter = {
        field: pill.field,
        stage: 'dimension',
        condition: { kind: 'list', values: [], exclude: true },
    };
    if (pill.date) filter.date = pill.date;
    return filter;
}

function shelfTarget(target: DropTarget, index: number | undefined): ShelfTarget {
    if (target.kind === 'shelf') return { shelf: target.shelf, index };
    if (target.kind === 'encoding') {
        return { shelf: 'marks', encoding: target.encoding, layerId: target.layerId };
    }
    throw new Error(`Target "${target.kind}" is not a shelf`);
}

function filterDrop(title: string, pill: Pill, resolved: ResolvedPill, sheet: Sheet): Drop {
    const id = nextId('f', sheetIds(sheet));
    return {
        settleId: `filter:${id}`,
        command: {
            label: `Filter on ${title}`,
            apply: (wb) => addFilter(wb, sheet.id, { ...keepAllFilter(pill, resolved), id }),
        },
    };
}

export interface Drop {
    command: Command;
    // data-settle-id of the pill or filter the drop creates, so the UI can settle it into place
    settleId?: string;
}

// The command a drop runs, or undefined when the drop is refused.
// `slot` is the insertion point counted over the shelf as it looks while dragging, with the
// dragged pill still in it (slot 2 = between the 2nd and 3rd pill). Undefined = at the end.
export function dropCommand(
    item: DragItem,
    target: DropTarget,
    slot: number | undefined,
    sheet: Sheet,
    workbook: Workbook,
): Drop | undefined {
    if (canDrop(item, target, sheet, workbook) === 'no') return undefined;
    const dataSource = sheetSource(workbook, sheet);
    const where = targetLabel(target);

    if (item.kind === 'filter') {
        const filter = sheet.filters.find((f) => f.id === item.filterId);
        const field = filter && findField(dataSource, filter.field);
        return {
            command: {
                label: `Remove filter on ${field?.name ?? item.filterId}`,
                apply: (wb) => removeFilter(wb, sheet.id, item.filterId),
            },
        };
    }

    const pill = draggedPill(item, sheet, workbook)!;
    const resolved = resolvePill(pill, dataSource)!;

    if (item.kind === 'field') {
        const title = pillTitle(pillText(pill, dataSource));
        if (target.kind === 'filters') return filterDrop(title, pill, resolved, sheet);
        const id = nextId('p', sheetIds(sheet));
        return {
            settleId: `pill:${id}`,
            command: {
                label: `Add ${title} to ${where}`,
                apply: (wb) =>
                    addFieldToShelf(wb, sheet.id, item.fieldId, shelfTarget(target, slot), {
                        id,
                    }),
            },
        };
    }

    // Moving a pill that is already on the sheet
    const title = pillTitle(pillText(pill, dataSource));
    if (target.kind === 'remove') {
        return {
            command: {
                label: `Remove ${title}`,
                apply: (wb) => removeField(wb, sheet.id, item.pillId),
            },
        };
    }
    // Like the original: the pill stays where it is and a filter on its field is added
    if (target.kind === 'filters') return filterDrop(title, pill, resolved, sheet);

    // moveField counts the index after the pill was taken out of its list
    const { location } = findPill(sheet, item.pillId)!;
    if (
        target.kind === 'encoding' &&
        location.shelf === 'marks' &&
        location.encoding === target.encoding &&
        location.layerId === (target.layerId ?? sheet.layers[0].id)
    ) {
        // Dropped back on its own encoding: nothing changes, so no undo step
        return { settleId: `pill:${item.pillId}`, command: { label: 'Move', apply: (wb) => wb } };
    }
    let index = slot;
    if (
        index !== undefined &&
        target.kind === 'shelf' &&
        location.shelf === target.shelf &&
        index > location.index
    ) {
        index -= 1;
    }
    return {
        settleId: `pill:${item.pillId}`,
        command: {
            label: `Move ${title} to ${where}`,
            apply: (wb) => moveField(wb, sheet.id, item.pillId, shelfTarget(target, index)),
        },
    };
}
