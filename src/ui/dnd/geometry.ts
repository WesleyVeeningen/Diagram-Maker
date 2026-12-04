// Where a drop lands on screen: the insertion slots of each drop target, measured from the
// DOM. Pointer drags pick the slot nearest the pointer, keyboard drags step through them.
//
// Markup contract (set by useDropTarget and the shelves):
//   [data-drop-id]      the target, with data-drop-order (keyboard order) and data-slot-mode
//   [data-slot-list]    the list inside it, with data-axis="x" (shelf) or "y" (card)
//   [data-slot-item]    each pill, as a direct child of the list
export type SlotMode = 'list' | 'end' | 'single';

export interface Point {
    x: number;
    y: number;
}

export interface Slot extends Point {
    targetId: string;
    // Insertion index over the list as it looks now. Undefined for single-slot targets.
    index?: number;
    // The insertion line to draw, in viewport coordinates
    line?: { x1: number; y1: number; x2: number; y2: number };
}

// Half the gap between pills, so the line sits in the middle of the gap
const HALF_GAP = 3;
const PILL_HALF = 11;

function listSlots(target: HTMLElement, targetId: string): Slot[] {
    const list = target.querySelector<HTMLElement>('[data-slot-list]') ?? target;
    const box = list.getBoundingClientRect();
    const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-slot-item]')).map(
        (item) => item.getBoundingClientRect(),
    );

    if (list.dataset.axis === 'y') {
        if (items.length === 0) {
            return [
                { targetId, index: 0, x: box.left + box.width / 2, y: box.top + box.height / 2 },
            ];
        }
        return Array.from({ length: items.length + 1 }, (_, index) => {
            const y =
                index < items.length
                    ? items[index].top - HALF_GAP
                    : items[index - 1].bottom + HALF_GAP;
            return {
                targetId,
                index,
                x: box.left + 24,
                y,
                line: { x1: box.left, y1: y, x2: box.right, y2: y },
            };
        });
    }

    // Horizontal shelf
    const centerY = box.top + box.height / 2;
    if (items.length === 0) {
        const x = box.left + 10;
        return [
            {
                targetId,
                index: 0,
                x: x + 4,
                y: centerY,
                line: { x1: x, y1: centerY - PILL_HALF, x2: x, y2: centerY + PILL_HALF },
            },
        ];
    }
    return Array.from({ length: items.length + 1 }, (_, index) => {
        const rect = items[Math.min(index, items.length - 1)];
        const x = index < items.length ? rect.left - HALF_GAP : rect.right + HALF_GAP;
        const y = rect.top + rect.height / 2;
        return {
            targetId,
            index,
            x,
            y,
            line: { x1: x, y1: rect.top, x2: x, y2: rect.bottom },
        };
    });
}

export function measureSlots(target: HTMLElement): Slot[] {
    const targetId = target.dataset.dropId ?? '';
    const mode = (target.dataset.slotMode ?? 'single') as SlotMode;
    if (mode === 'single') {
        const box = target.getBoundingClientRect();
        return [{ targetId, x: box.left + box.width / 2, y: box.top + box.height / 2 }];
    }
    const slots = listSlots(target, targetId);
    // "end": you can only add at the end (like Filters), so offer just the last slot
    if (mode === 'end') return [{ ...slots[slots.length - 1], index: undefined }];
    return slots;
}

export function nearestSlot(slots: Slot[], point: Point): Slot | undefined {
    let best: Slot | undefined;
    let bestDistance = Infinity;
    for (const slot of slots) {
        const distance = Math.hypot(slot.x - point.x, slot.y - point.y);
        if (distance < bestDistance) {
            best = slot;
            bestDistance = distance;
        }
    }
    return best;
}

// The drop target under a point. Targets can nest, so the smallest one wins.
export function targetAt(point: Point): HTMLElement | undefined {
    let best: HTMLElement | undefined;
    let bestArea = Infinity;
    for (const element of document.querySelectorAll<HTMLElement>('[data-drop-id]')) {
        const box = element.getBoundingClientRect();
        const inside =
            point.x >= box.left &&
            point.x <= box.right &&
            point.y >= box.top &&
            point.y <= box.bottom;
        const area = box.width * box.height;
        if (inside && area < bestArea) {
            best = element;
            bestArea = area;
        }
    }
    return best;
}

// Every drop target on screen in keyboard order, keeping those `keep` allows
export function orderedTargets(keep: (targetId: string) => boolean): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-drop-id]'))
        .filter((element) => keep(element.dataset.dropId ?? ''))
        .sort((a, b) => Number(a.dataset.dropOrder) - Number(b.dataset.dropOrder));
}

// The next keyboard stop. Left/Right step through the slots one by one (crossing into the
// next target at the ends). Up/Down jump between targets and land on their last slot,
// because adding at the end is what you want most of the time.
export function nextKeyboardSlot(
    targets: HTMLElement[],
    current: { targetId: string; slot?: number } | undefined,
    key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
): Slot | undefined {
    const perTarget = targets.map(measureSlots);
    if (perTarget.length === 0) return undefined;

    const at = current ? targets.findIndex((t) => t.dataset.dropId === current.targetId) : -1;
    const lastOf = (index: number) => {
        const slots = perTarget[index];
        return slots[slots.length - 1];
    };
    const count = perTarget.length;

    if (at === -1) return key === 'ArrowUp' || key === 'ArrowLeft' ? lastOf(count - 1) : lastOf(0);
    if (key === 'ArrowDown') return lastOf((at + 1) % count);
    if (key === 'ArrowUp') return lastOf((at - 1 + count) % count);

    const flat = perTarget.flat();
    const here = flat.findIndex(
        (slot) => slot.targetId === current!.targetId && slot.index === current!.slot,
    );
    const step = key === 'ArrowRight' ? 1 : -1;
    const from = here === -1 ? flat.indexOf(lastOf(at)) : here;
    return flat[(from + step + flat.length) % flat.length];
}
