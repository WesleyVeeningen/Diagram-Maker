// Drag feedback state: what is being dragged and which target it is over.
// Ephemeral, never in the workbook or the undo history.
import { create } from 'zustand';
import type { DragItem, Verdict } from './rules.ts';

export interface DragUi {
    item?: DragItem;
    // canDrop() for every target, worked out once when the drag starts
    verdicts: Record<string, Verdict>;
    // The target under the pointer (or keyboard focus point), and the insertion slot on it
    over?: { targetId: string; slot?: number };
}

export const useDragUi = create<DragUi>()(() => ({ verdicts: {} }));

// How a drop target should look right now
export type DropLook = 'idle' | 'accepts' | 'rejects' | 'over' | 'over-replace' | 'over-reject';

export function useDropLook(targetId: string): DropLook {
    return useDragUi((state) => {
        if (!state.item) return 'idle';
        const verdict = state.verdicts[targetId] ?? 'no';
        if (state.over?.targetId === targetId) {
            if (verdict === 'no') return 'over-reject';
            return verdict === 'replace' ? 'over-replace' : 'over';
        }
        return verdict === 'no' ? 'rejects' : 'accepts';
    });
}

// True while this draggable is the one in flight
export function useIsDragging(item: DragItem): boolean {
    return useDragUi((state) => {
        const current = state.item;
        if (!current || current.kind !== item.kind) return false;
        if (current.kind === 'field' && item.kind === 'field')
            return current.fieldId === item.fieldId;
        if (current.kind === 'pill' && item.kind === 'pill') return current.pillId === item.pillId;
        if (current.kind === 'filter' && item.kind === 'filter')
            return current.filterId === item.filterId;
        return false;
    });
}
