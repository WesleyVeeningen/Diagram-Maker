// Thin wrappers over @dnd-kit/core so components only deal with our own types.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { useDropLook, useIsDragging } from './dragState.ts';
import type { SlotMode } from './geometry.ts';
import { targetId, type DragItem, type DropTarget } from './rules.ts';

export function dragId(item: DragItem): string {
    if (item.kind === 'field') return `field:${item.fieldId}`;
    if (item.kind === 'pill') return `pill:${item.pillId}`;
    return `filter:${item.filterId}`;
}

// Make an element draggable. Spread `handlers` and `attributes` on it.
export function useDragSource(item: DragItem, label: string) {
    const { setNodeRef, listeners, attributes } = useDraggable({
        id: dragId(item),
        data: { item, label },
    });
    const dragging = useIsDragging(item);
    return { setNode: setNodeRef, handlers: listeners, attributes, dragging };
}

// Make an element a drop target. `order` is its place in the keyboard drag order.
export function useDropTarget(target: DropTarget, order: number, slotMode: SlotMode) {
    const id = targetId(target);
    const { setNodeRef } = useDroppable({ id, data: { target } });
    const look = useDropLook(id);
    return {
        setNode: setNodeRef,
        look,
        attributes: {
            'data-drop-id': id,
            'data-drop-order': order,
            'data-slot-mode': slotMode,
            'data-drop': look,
        },
    };
}
