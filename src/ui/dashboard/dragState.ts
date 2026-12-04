// Dragging onto the dashboard canvas: a sheet or object from the pane, or a tile by its
// grip. Plain pointer events with the pointer captured, so the drag keeps tracking outside
// the element. Ephemeral state, never in the workbook or the undo history.
import type { PointerEvent as ReactPointerEvent } from 'react';
import { create } from 'zustand';
import type { DropSubject, Point } from '../../dashboard/index.ts';

export interface DashboardDrag {
    subject: DropSubject;
    // Shown on the ghost and in the undo label
    label: string;
    // Pointer position in the window
    client: Point;
    // Shift flips tiled and floating for this one drop (dashboards-sharing.md §1.2)
    shift: boolean;
}

interface DragStore {
    drag?: DashboardDrag;
}

export const useDashboardDrag = create<DragStore>()(() => ({}));

// The canvas says how to drop; the drag only knows when
type DropHandler = (drag: DashboardDrag) => void;
let dropHandler: DropHandler | undefined;

export function setDropHandler(handler: DropHandler | undefined) {
    dropHandler = handler;
}

// Movement before a press becomes a drag, so a click or double-click still works
const THRESHOLD = 4;

// Start tracking a press. It turns into a drag once the pointer moves a few pixels.
export function pressToDrag(
    event: ReactPointerEvent<HTMLElement>,
    subject: DropSubject,
    label: string,
) {
    if (event.button !== 0) return;
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let dragging = false;
    element.setPointerCapture?.(pointerId);

    function update(client: Point, shift: boolean) {
        if (!dragging) {
            if (Math.hypot(client.x - start.x, client.y - start.y) < THRESHOLD) return;
            dragging = true;
            document.documentElement.classList.add('dm-dash-dragging');
        }
        useDashboardDrag.setState({ drag: { subject, label, client, shift } });
    }

    function onMove(e: PointerEvent) {
        if (e.pointerId !== pointerId) return;
        update({ x: e.clientX, y: e.clientY }, e.shiftKey);
    }
    function onKey(e: KeyboardEvent) {
        const drag = useDashboardDrag.getState().drag;
        if (e.key === 'Escape') {
            e.preventDefault();
            stop();
            return;
        }
        if (e.key === 'Shift' && drag) {
            useDashboardDrag.setState({ drag: { ...drag, shift: e.type === 'keydown' } });
        }
    }
    function onUp(e: PointerEvent) {
        if (e.pointerId !== pointerId) return;
        const drag = useDashboardDrag.getState().drag;
        stop();
        if (dragging && drag) dropHandler?.({ ...drag, client: { x: e.clientX, y: e.clientY } });
    }
    function stop() {
        element.releasePointerCapture?.(pointerId);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', stop);
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('keyup', onKey, true);
        document.documentElement.classList.remove('dm-dash-dragging');
        useDashboardDrag.setState({ drag: undefined });
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
}

// Follow a press 1:1 until release: for resizing splits and floating tiles. `onMove` gets
// the distance from the press; `onEnd` gets it too, or nothing when Escape cancelled.
export function trackPointer(
    event: ReactPointerEvent<HTMLElement>,
    onMove: (delta: Point, shift: boolean) => void,
    onEnd: (delta: Point | undefined, shift: boolean) => void,
) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let last = { x: 0, y: 0 };
    let shift = event.shiftKey;
    element.setPointerCapture?.(pointerId);
    document.documentElement.classList.add('dm-dash-dragging');

    function move(e: PointerEvent) {
        if (e.pointerId !== pointerId) return;
        last = { x: e.clientX - start.x, y: e.clientY - start.y };
        shift = e.shiftKey;
        onMove(last, shift);
    }
    function up(e: PointerEvent) {
        if (e.pointerId !== pointerId) return;
        stop();
        onEnd({ x: e.clientX - start.x, y: e.clientY - start.y }, e.shiftKey);
    }
    function key(e: KeyboardEvent) {
        if (e.key === 'Escape') {
            e.preventDefault();
            stop();
            onEnd(undefined, false);
        } else if (e.key === 'Shift') {
            shift = e.type === 'keydown';
            onMove(last, shift);
        }
    }
    function cancel() {
        stop();
        onEnd(undefined, false);
    }
    function stop() {
        element.releasePointerCapture?.(pointerId);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('keyup', key, true);
        document.documentElement.classList.remove('dm-dash-dragging');
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
}
