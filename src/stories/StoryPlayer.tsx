// A story in the read-only viewer: the navigator and the point on screen. The arrow keys
// step through the points anywhere on the page that isn't a text field or another tab list.
// Readers can still filter and click a point; stepping away and back shows the point as the
// story keeps it again.
import './stories.css';
import { useEffect, useRef } from 'react';
import type { Id, Workbook } from '../spec/index.ts';
import { useEditorStore } from '../ui/context.ts';
import { useLivePoint } from './useLivePoint.ts';
import type { Story } from './schema.ts';
import { StoryFrame } from './StoryFrame.tsx';
import { useStoryCursor } from './useStoryCursor.ts';

// Keys pressed here belong to the control, not to the story
function ownsArrows(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return (
        target.closest(
            'input, textarea, select, [contenteditable="true"], [role="tablist"], [role="slider"], [role="menu"], [role="listbox"]',
        ) !== null
    );
}

export function StoryPlayer({
    story,
    base,
}: {
    story: Story;
    // The workbook as the file has it. Points lay their state over this, not over what the
    // reader changed on other tabs, so every point shows what its author kept.
    base: Workbook;
}) {
    const store = useEditorStore();
    const cursor = useStoryCursor(story);
    const live = useLivePoint(base, cursor.point);

    const step = useRef(cursor);
    useEffect(() => {
        step.current = cursor;
    });
    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            if (ownsArrows(event.target)) return;
            event.preventDefault();
            const { index, select } = step.current;
            select(index + (event.key === 'ArrowRight' ? 1 : -1));
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    function navigate(id: Id) {
        const at = story.points.findIndex((p) => p.target === id);
        if (at !== -1) cursor.select(at);
        else store.getState().setActive(id);
    }

    return (
        <section className="dm-viewer-work dm-story-player" aria-label={story.name}>
            <StoryFrame
                story={story}
                cursor={cursor}
                live={live}
                onNavigate={navigate}
                empty={<p className="dm-zone-message">This story has no points</p>}
            />
        </section>
    );
}
