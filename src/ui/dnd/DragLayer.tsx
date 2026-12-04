// The drag-and-drop layer around the editor: sensors, hit testing, the ghost pill, the
// insertion line and the drop motion. The rules live in rules.ts; this file only wires
// them to @dnd-kit/core and the DOM.
import {
    DndContext,
    DragOverlay,
    PointerSensor,
    useSensor,
    useSensors,
    type Announcements,
    type CollisionDetection,
    type DragEndEvent,
    type DragMoveEvent,
    type DragStartEvent,
    type DropAnimationFunction,
    type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { useRef, useState, type ReactNode } from 'react';
import { findField, findPill, type Sheet, type Workbook } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { JumpKeyboardSensor } from './keyboardSensor.ts';
import { hierarchyDropAt, showHierarchyTarget } from '../data-pane/hierarchyDrop.ts';
import { pillText, previewPill, type PillText } from '../labels.ts';
import { activeSheet, sheetSource } from '../lookups.ts';
import { activeLayerId } from '../marks/cardState.ts';
import { PillChip } from '../shell/PillChip.tsx';
import { useDragUi } from './dragState.ts';
import {
    measureSlots,
    nearestSlot,
    nextKeyboardSlot,
    orderedTargets,
    targetAt,
    type Point,
    type Slot,
} from './geometry.ts';
import {
    canDrop,
    dropCommand,
    homeOf,
    onLayer,
    targetId,
    targetLabel,
    type DragItem,
    type DropTarget,
} from './rules.ts';

// Every target there can be. Targets that aren't on screen (Shape on a bar chart) are
// never hit, because only mounted droppables are tested.
const allTargets: DropTarget[] = [
    { kind: 'shelf', shelf: 'columns' },
    { kind: 'shelf', shelf: 'rows' },
    { kind: 'shelf', shelf: 'pages' },
    { kind: 'filters' },
    ...(['color', 'size', 'shape', 'angle', 'label', 'detail', 'tooltip', 'path'] as const).map(
        (encoding): DropTarget => ({ kind: 'encoding', encoding }),
    ),
    { kind: 'remove' },
];

// How the ghost leaves the screen once the drag is over
type DropPlan =
    | { kind: 'settle'; settleId: string }
    | { kind: 'return' }
    | { kind: 'remove' }
    | { kind: 'none' };

interface Ghost {
    text: PillText;
    // Where the ghost pill sits inside the overlay box (the size of the dragged element)
    offset: Point;
}

const PILL_HEIGHT = 22;

function isKeyboardEvent(event: Event | null): boolean {
    return typeof KeyboardEvent !== 'undefined' && event instanceof KeyboardEvent;
}

function pointerOf(event: Event | null): Point | undefined {
    if (event && 'clientX' in event && 'clientY' in event) {
        return { x: Number(event.clientX), y: Number(event.clientY) };
    }
    return undefined;
}

function prefersReducedMotion(): boolean {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

// Motion values come from the theme tokens, so a re-theme changes them in one place
function motionToken(name: string, fallback: string): string {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
}

function tokenMs(name: string, fallback: number): number {
    const value = parseFloat(motionToken(name, ''));
    return Number.isFinite(value) ? value : fallback;
}

function itemOf(data: unknown): { item: DragItem; label: string } | undefined {
    if (data && typeof data === 'object' && 'item' in data) {
        return data as { item: DragItem; label: string };
    }
    return undefined;
}

function ghostText(item: DragItem, sheet: Sheet, workbook: Workbook): PillText | undefined {
    const dataSource = sheetSource(workbook, sheet);
    if (item.kind === 'field') {
        const field = findField(dataSource, item.fieldId);
        return field ? pillText(previewPill(field), dataSource) : undefined;
    }
    if (item.kind === 'pill') {
        const located = findPill(sheet, item.pillId);
        return located ? pillText(located.pill, dataSource) : undefined;
    }
    const filter = sheet.filters.find((f) => f.id === item.filterId);
    const field = filter && findField(dataSource, filter.field);
    return field ? { name: field.name, kind: 'discrete', field } : undefined;
}

function parseTarget(id: string): DropTarget | undefined {
    return allTargets.find((target) => targetId(target) === id);
}

export function DragLayer({ children }: { children: ReactNode }) {
    const store = useEditorStore();
    const [ghost, setGhost] = useState<Ghost>();
    const [line, setLine] = useState<Slot['line']>();
    const [keyboard, setKeyboard] = useState(false);
    // How the ghost reads: about to be removed, refused by the target under it, or fine
    const ghostState = useDragUi((ui) => {
        if (!ui.item) return 'idle';
        if (ui.over?.targetId === 'remove') return 'removing';
        if (!ui.over) return ui.item.kind !== 'field' && !keyboard ? 'removing' : 'idle';
        return (ui.verdicts[ui.over.targetId] ?? 'no') === 'no' ? 'refused' : 'idle';
    });

    // Refs: read by dnd-kit callbacks that outlive a render
    const keyboardPoint = useRef<Point | null>(null);
    const ghostOffset = useRef<Point>({ x: 0, y: 0 });
    const dropPlan = useRef<DropPlan>({ kind: 'none' });
    const viaKeyboard = useRef(false);

    const sheetNow = () => {
        const { workbook, activeId } = store.getState();
        return { workbook, sheet: activeSheet(workbook, activeId) };
    };

    // Keyboard dragging jumps between drop slots instead of moving 25px per key press
    const coordinateGetter: KeyboardCoordinateGetter = (event) => {
        const key = event.code;
        if (
            key !== 'ArrowLeft' &&
            key !== 'ArrowRight' &&
            key !== 'ArrowUp' &&
            key !== 'ArrowDown'
        ) {
            return undefined;
        }
        event.preventDefault();
        const ui = useDragUi.getState();
        const targets = orderedTargets((id) => (ui.verdicts[id] ?? 'no') !== 'no');
        const slot = nextKeyboardSlot(targets, ui.over, key);
        if (!slot) return undefined;
        keyboardPoint.current = { x: slot.x, y: slot.y };
        // Put the ghost right after the insertion point
        return {
            x: slot.x + 6 - ghostOffset.current.x,
            y: slot.y - PILL_HEIGHT / 2 - ghostOffset.current.y,
        };
    };

    const sensors = useSensors(
        // A few pixels of travel before a drag starts, so a click still opens the pill menu
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(JumpKeyboardSensor, {
            // Space picks up and drops; Enter is left for opening the pill menu
            keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
            coordinateGetter,
        }),
    );

    // The smallest target under the pointer (or the keyboard's point) wins
    const collision: CollisionDetection = ({
        pointerCoordinates,
        droppableContainers,
        droppableRects,
    }) => {
        const point = pointerCoordinates ?? keyboardPoint.current;
        if (!point) return [];
        const hits = [];
        for (const container of droppableContainers) {
            const rect = droppableRects.get(container.id);
            if (!rect) continue;
            const inside =
                point.x >= rect.left &&
                point.x <= rect.left + rect.width &&
                point.y >= rect.top &&
                point.y <= rect.top + rect.height;
            if (inside) {
                hits.push({
                    id: container.id,
                    data: { droppableContainer: container, value: rect.width * rect.height },
                });
            }
        }
        return hits.sort((a, b) => a.data.value - b.data.value);
    };

    function handleStart(event: DragStartEvent) {
        const dragged = itemOf(event.active.data.current);
        const { workbook, sheet } = sheetNow();
        if (!dragged || !sheet) return;

        viaKeyboard.current = isKeyboardEvent(event.activatorEvent);
        keyboardPoint.current = null;
        setKeyboard(viaKeyboard.current);

        // Place the ghost pill where it was grabbed. A field row is wider than its pill,
        // so the pill goes under the pointer instead of at the row's left edge.
        const box = event.active.rect.current.initial;
        const pointer = pointerOf(event.activatorEvent);
        let offset = { x: 0, y: 0 };
        if (dragged.item.kind === 'field' && box) {
            const grabX = pointer ? pointer.x - box.left - 14 : 8;
            offset = {
                x: Math.max(0, Math.min(grabX, box.width - 72)),
                y: (box.height - PILL_HEIGHT) / 2,
            };
        }
        ghostOffset.current = offset;

        const text = ghostText(dragged.item, sheet, workbook);
        if (text) setGhost({ text, offset });

        const verdicts: Record<string, ReturnType<typeof canDrop>> = {};
        // Encodings belong to the Marks card on screen
        const layerId = activeLayerId(sheet);
        for (const target of allTargets) {
            const onCard = onLayer(target, layerId);
            verdicts[targetId(target)] = canDrop(dragged.item, onCard, sheet, workbook);
        }
        // A keyboard drag of a pill starts on its own shelf; a pointer drag starts nowhere
        const over = viaKeyboard.current ? homeOf(dragged.item, sheet) : undefined;
        useDragUi.setState({ item: dragged.item, verdicts, over });
        document.documentElement.classList.add('dm-dragging');
    }

    // Where the drag points now: the pointer, or the slot the keyboard moved to
    function dragPoint(event: DragMoveEvent | DragEndEvent): Point | null {
        if (viaKeyboard.current) return keyboardPoint.current;
        const start = pointerOf(event.activatorEvent);
        return start ? { x: start.x + event.delta.x, y: start.y + event.delta.y } : null;
    }

    // The target and insertion slot under the drag point
    function locate(
        event: DragMoveEvent | DragEndEvent,
    ): { targetId: string; slot?: Slot } | undefined {
        const point = dragPoint(event);
        const element = point ? targetAt(point) : undefined;
        if (!point || !element) return undefined;
        return {
            targetId: element.dataset.dropId ?? '',
            slot: nearestSlot(measureSlots(element), point),
        };
    }

    // Runs on every move. Hit testing is ours (targetAt) rather than dnd-kit's `over`,
    // which arrives one event after the move that reached a target.
    function handleMove(event: DragMoveEvent) {
        const ui = useDragUi.getState();
        // A field over another field in the data pane: a hierarchy drop (#25)
        if (ui.item?.kind === 'field') {
            const { workbook, sheet } = sheetNow();
            const point = dragPoint(event);
            const source = sheet ? sheetSource(workbook, sheet) : workbook.dataSources[0];
            showHierarchyTarget(hierarchyDropAt(ui.item.fieldId, point, workbook, source), point);
        }
        const found = locate(event);
        if (!found) {
            if (ui.over) useDragUi.setState({ over: undefined });
            setLine(undefined);
            return;
        }
        const index = found.slot?.index;
        if (ui.over?.targetId !== found.targetId || ui.over.slot !== index) {
            useDragUi.setState({ over: { targetId: found.targetId, slot: index } });
        }
        const accepted = (ui.verdicts[found.targetId] ?? 'no') !== 'no';
        setLine(accepted ? found.slot?.line : undefined);
    }

    function finish() {
        document.documentElement.classList.remove('dm-dragging');
        // dnd-kit swallows the click that follows a pointer drop, so no menu opens by accident
        useDragUi.setState({ item: undefined, over: undefined, verdicts: {} });
        setLine(undefined);
        keyboardPoint.current = null;
    }

    function handleEnd(event: DragEndEvent) {
        const dragged = itemOf(event.active.data.current);
        const { workbook, sheet } = sheetNow();
        const found = locate(event);
        const over = found && { targetId: found.targetId, slot: found.slot?.index };
        finish();
        showHierarchyTarget(undefined, null);
        if (!dragged || !sheet) return;

        // A field dropped on another field in the data pane builds a hierarchy (#25)
        if (dragged.item.kind === 'field') {
            const point = dragPoint(event);
            const source = sheetSource(workbook, sheet);
            const command = hierarchyDropAt(dragged.item.fieldId, point, workbook, source);
            if (command) {
                store.getState().dispatch(command);
                dropPlan.current = { kind: viaKeyboard.current ? 'none' : 'remove' };
                return;
            }
        }

        // Letting go of a pill outside every target takes it off, like dragging it away.
        // Keyboard drops never remove: Space over nothing is a no-op.
        const parsed = over ? parseTarget(over.targetId) : undefined;
        let target = parsed && onLayer(parsed, activeLayerId(sheet));
        if (!target && !viaKeyboard.current && dragged.item.kind !== 'field') {
            target = { kind: 'remove' };
        }

        const drop = target && dropCommand(dragged.item, target, over?.slot, sheet, workbook);
        if (!drop) {
            dropPlan.current = { kind: viaKeyboard.current ? 'none' : 'return' };
            return;
        }
        store.getState().dispatch(drop.command);

        if (viaKeyboard.current) dropPlan.current = { kind: 'none' };
        else if (target!.kind === 'remove') dropPlan.current = { kind: 'remove' };
        else if (drop.settleId) dropPlan.current = { kind: 'settle', settleId: drop.settleId };
        else dropPlan.current = { kind: 'remove' };
    }

    function handleCancel() {
        finish();
        dropPlan.current = { kind: viaKeyboard.current ? 'none' : 'return' };
    }

    // The ghost settles into the pill it became, flies home after a refused drop, or
    // fades out when the pill was removed. Keyboard drags skip all of it.
    const dropAnimation: DropAnimationFunction = ({ active, dragOverlay }) => {
        const plan = dropPlan.current;
        dropPlan.current = { kind: 'none' };
        const pill = dragOverlay.node.querySelector<HTMLElement>('[data-ghost]');
        if (plan.kind === 'none' || !pill || prefersReducedMotion()) return;

        const easing = motionToken('--ease-out', 'ease-out');
        const from = pill.getBoundingClientRect();
        const tilt = 'rotate(-1.5deg)';

        if (plan.kind === 'remove') {
            return pill
                .animate(
                    [
                        { opacity: 1, transform: tilt },
                        { opacity: 0, transform: `${tilt} scale(0.92)` },
                    ],
                    { duration: tokenMs('--dur-fast', 120), easing, fill: 'forwards' },
                )
                .finished.then(() => undefined);
        }

        const duration = tokenMs('--dur-base', 200);
        if (plan.kind === 'settle') {
            const landing = document.querySelector<HTMLElement>(
                `[data-settle-id="${CSS.escape(plan.settleId)}"]`,
            );
            if (!landing) return;
            const to = landing.getBoundingClientRect();
            // Opacity, not visibility: the pill must stay grabbable while it settles
            landing.style.opacity = '0';
            return pill
                .animate(
                    [
                        { transform: tilt },
                        {
                            transform: `translate(${to.left - from.left}px, ${to.top - from.top}px)`,
                        },
                    ],
                    {
                        duration,
                        easing: motionToken('--ease-out-strong', easing),
                        fill: 'forwards',
                    },
                )
                .finished.then(() => {
                    landing.style.opacity = '';
                });
        }

        // Back to where it came from
        const source = active.node.getBoundingClientRect();
        const offset = ghostOffset.current;
        const dx = source.left + offset.x - from.left;
        const dy = source.top + offset.y - from.top;
        const isField = active.data.current && itemOf(active.data.current)?.item.kind === 'field';
        if (!isField) active.node.style.opacity = '0';
        return pill
            .animate(
                [
                    { transform: tilt, opacity: 1 },
                    { transform: `translate(${dx}px, ${dy}px)`, opacity: isField ? 0 : 1 },
                ],
                { duration, easing, fill: 'forwards' },
            )
            .finished.then(() => {
                active.node.style.opacity = '';
            });
    };

    const announcements: Announcements = {
        onDragStart: ({ active }) =>
            `Picked up ${itemOf(active.data.current)?.label ?? 'field'}. Arrow keys choose a place, Space drops, Escape cancels.`,
        onDragOver: ({ over }) => {
            const target = over && parseTarget(String(over.id));
            if (!target) return 'Not over a shelf.';
            const verdict = useDragUi.getState().verdicts[String(over.id)];
            return verdict === 'no'
                ? `${targetLabel(target)} does not take this field.`
                : `Over ${targetLabel(target)}.`;
        },
        onDragEnd: ({ over }) => {
            const target = over && parseTarget(String(over.id));
            return target ? `Dropped on ${targetLabel(target)}.` : 'Dropped.';
        },
        onDragCancel: () => 'Drag cancelled.',
    };

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={collision}
            autoScroll={false}
            onDragStart={handleStart}
            onDragMove={handleMove}
            onDragEnd={handleEnd}
            onDragCancel={handleCancel}
            accessibility={{
                announcements,
                screenReaderInstructions: {
                    draggable:
                        'Press Space to pick up. Arrow keys move between shelves, Space drops, Escape cancels. Enter opens the menu.',
                },
            }}
        >
            {children}
            <DragOverlay
                dropAnimation={dropAnimation}
                transition={() => undefined}
                zIndex={50}
                // The ghost never takes clicks, also not while it settles after a drop
                style={{ pointerEvents: 'none' }}
            >
                {ghost ? (
                    <div className="dm-ghost-box">
                        <PillChip
                            text={ghost.text}
                            ghost
                            keyboard={keyboard}
                            className={ghostState === 'idle' ? undefined : `is-${ghostState}`}
                            style={{ left: ghost.offset.x, top: ghost.offset.y }}
                        />
                    </div>
                ) : null}
            </DragOverlay>
            {line ? (
                <div
                    className="dm-insert"
                    aria-hidden="true"
                    style={{
                        left: line.x1,
                        top: line.y1,
                        width: Math.max(2, line.x2 - line.x1),
                        height: Math.max(2, line.y2 - line.y1),
                    }}
                    data-axis={line.x1 === line.x2 ? 'x' : 'y'}
                />
            ) : null}
        </DndContext>
    );
}
