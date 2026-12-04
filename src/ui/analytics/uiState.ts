// Ephemeral state of the Analytics pane: the item being dragged and the target under it,
// and which item's dialog or menu is open. Never in the workbook or the undo history.
//
// The pane (where a drag starts) and the drop zones over the view (where it ends) live in
// different parts of the editor, so they meet here.
import { create } from 'zustand';
import type { DropContext, DropTarget, PaletteItem } from './catalog.ts';

export interface AnalyticsUi {
    drag?: {
        item: PaletteItem;
        // Keyboard drags move focus between target buttons instead of following a pointer
        mode: 'pointer' | 'keyboard';
        x: number;
        y: number;
        // Key of the target under the pointer (targetKey)
        over?: string;
    };
    // What the drop zones offer on the view on screen, published by them while dragging
    zones?: { context: DropContext; targets: { target: DropTarget; disabled?: string }[] };
    // The item whose edit dialog is open, or 'totals' for the totals dialog
    editing?: string;
    menu?: { itemId: string; x: number; y: number };
}

export const useAnalyticsUi = create<AnalyticsUi>()(() => ({}));

export function targetKey(target: DropTarget): string {
    if (target.kind === 'axis') return `axis:${target.pillId}:${target.scope}`;
    if (target.kind === 'model') return `model:${target.model}`;
    if (target.kind === 'forecast' || target.kind === 'cluster') return target.kind;
    return `totals:${target.which}`;
}
