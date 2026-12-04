// The navigator above a story: one entry per point in the story's style (caption boxes,
// numbers, dots, or just the arrows), with previous and next on either side. A tab list, so
// the arrow keys walk the points. In the editor, entries also drag to a new place, and
// Alt + arrow moves the current point.
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Story } from '../spec/index.ts';
import { Icon } from '../ui/shell/Icon.tsx';

interface NavigatorProps {
    story: Story;
    index: number;
    onSelect(index: number): void;
    // Editor only
    onMove?(from: number, to: number): void;
    // Editor only: the current point has changes that aren't kept yet
    dirty?: boolean;
}

// How far the pointer travels before a press becomes a drag
const DRAG_SLOP = 4;

interface Drag {
    from: number;
    pointerId: number;
    startX: number;
    // The index the point would land on; undefined until the pointer passed DRAG_SLOP
    to?: number;
}

export function Navigator({ story, index, onSelect, onMove, dirty }: NavigatorProps) {
    const listRef = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<Drag>();
    // A drag ends in a click on the entry it started on: that click isn't a selection
    const dragged = useRef(false);
    const points = story.points;
    const count = points.length;

    function go(next: number, focus: boolean) {
        if (next < 0 || next >= count) return;
        onSelect(next);
        if (focus) {
            requestAnimationFrame(() =>
                listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus(),
            );
        }
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : undefined;
        if (step !== undefined && event.altKey && onMove) {
            const to = index + step;
            if (to >= 0 && to < count) onMove(index, to);
        } else if (step !== undefined) go(index + step, true);
        else if (event.key === 'Home') go(0, true);
        else if (event.key === 'End') go(count - 1, true);
        else return;
        event.preventDefault();
    }

    // Where the pointer would drop the dragged point: before the first entry whose middle
    // is right of the pointer, counted without the dragged entry itself
    function dropIndex(clientX: number, from: number): number {
        const entries = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-index]') ?? [])];
        let slot = 0;
        for (const entry of entries) {
            const at = Number(entry.dataset.index);
            if (at === from) continue;
            const box = entry.getBoundingClientRect();
            if (clientX > box.left + box.width / 2) slot++;
        }
        return slot;
    }

    function onPointerDown(event: PointerEvent<HTMLButtonElement>, at: number) {
        if (!onMove || event.button !== 0 || count < 2) return;
        dragged.current = false;
        setDrag({ from: at, pointerId: event.pointerId, startX: event.clientX });
    }

    function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        // Released somewhere we didn't hear about: no drag any more
        if (event.buttons === 0) {
            setDrag(undefined);
            return;
        }
        if (drag.to === undefined && Math.abs(event.clientX - drag.startX) < DRAG_SLOP) return;
        if (drag.to === undefined) event.currentTarget.setPointerCapture(event.pointerId);
        const to = dropIndex(event.clientX, drag.from);
        if (to !== drag.to) setDrag({ ...drag, to });
    }

    function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        setDrag(undefined);
        if (drag.to === undefined) return;
        dragged.current = true;
        if (drag.to !== drag.from) onMove?.(drag.from, drag.to);
    }

    const style = story.navigator;
    const current = points[index];

    return (
        <nav className="dm-story-nav" data-style={style} aria-label="Story points">
            <button
                type="button"
                className="dm-btn is-icon dm-story-step"
                aria-label="Previous point"
                title="Previous point (←)"
                disabled={index <= 0}
                onClick={() => go(index - 1, false)}
                data-testid="story-prev"
            >
                <Icon name="chev" className="dm-story-chev is-prev" />
            </button>
            {style === 'arrows' ? (
                <p className="dm-story-arrows-caption" aria-live="polite">
                    <span>{current?.caption || 'No caption'}</span>
                    <span className="dm-story-count">
                        {count === 0 ? 'No points' : `${index + 1} of ${count}`}
                    </span>
                </p>
            ) : (
                <div
                    ref={listRef}
                    role="tablist"
                    aria-label="Story points"
                    className="dm-story-list"
                    onKeyDown={onKeyDown}
                    data-dragging={drag?.to !== undefined}
                >
                    {points.map((point, at) => {
                        const selected = at === index;
                        const label = point.caption || `Point ${at + 1}`;
                        const dropping =
                            drag?.to !== undefined && drag.from !== at
                                ? dropSide(drag.from, drag.to, at, count)
                                : undefined;
                        return (
                            <button
                                key={point.id}
                                type="button"
                                role="tab"
                                className="dm-story-entry"
                                aria-selected={selected}
                                aria-label={style === 'captions' ? undefined : label}
                                title={
                                    onMove
                                        ? `${label}. Drag to move, or Alt + arrow keys`
                                        : style === 'captions'
                                          ? undefined
                                          : label
                                }
                                tabIndex={selected ? 0 : -1}
                                data-index={at}
                                data-drop={dropping}
                                data-lifted={drag?.to !== undefined && drag.from === at}
                                data-draggable={onMove !== undefined}
                                data-testid="story-entry"
                                onClick={() => {
                                    if (dragged.current) {
                                        dragged.current = false;
                                        return;
                                    }
                                    go(at, false);
                                }}
                                onPointerDown={(event) => onPointerDown(event, at)}
                                onPointerMove={onPointerMove}
                                onPointerUp={onPointerUp}
                                onPointerCancel={() => setDrag(undefined)}
                            >
                                {style === 'captions' ? (
                                    <span className="dm-story-caption">{label}</span>
                                ) : style === 'numbers' ? (
                                    <span className="dm-story-number">{at + 1}</span>
                                ) : (
                                    <span className="dm-story-dot" />
                                )}
                                {selected && dirty ? (
                                    <span className="dm-story-changed" title="Changed" />
                                ) : null}
                            </button>
                        );
                    })}
                </div>
            )}
            <button
                type="button"
                className="dm-btn is-icon dm-story-step"
                aria-label="Next point"
                title="Next point (→)"
                disabled={index >= count - 1}
                onClick={() => go(index + 1, false)}
                data-testid="story-next"
            >
                <Icon name="chev" className="dm-story-chev is-next" />
            </button>
        </nav>
    );
}

// Which edge of entry `at` shows the drop line while `from` is dragged to slot `to`. Slots
// count the entries without the dragged one, so the last slot is after all of them.
function dropSide(
    from: number,
    to: number,
    at: number,
    total: number,
): 'before' | 'after' | undefined {
    const slot = at > from ? at - 1 : at;
    if (slot === to) return 'before';
    if (to === total - 1 && slot === to - 1) return 'after';
    return undefined;
}
