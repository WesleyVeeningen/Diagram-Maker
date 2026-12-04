// The story's frame, shared by the editor and the viewer: title, navigator, and the point's
// canvas at the story's size.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { canvasSize, type Size } from '../dashboard/index.ts';
import type { Id } from '../spec/index.ts';
import { PointCanvas } from './PointCanvas.tsx';
import type { LivePoint } from './useLivePoint.ts';
import type { StoryCursor } from './useStoryCursor.ts';
import { Navigator } from './Navigator.tsx';
import type { Story } from './schema.ts';

// The box the point is drawn in: the story's size, or all the room there is
function useFrameSize(story: Story) {
    const ref = useRef<HTMLDivElement>(null);
    const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const host = ref.current!;
        const measure = () =>
            setRoom((old) =>
                old.width === host.clientWidth && old.height === host.clientHeight
                    ? old
                    : { width: host.clientWidth, height: host.clientHeight },
            );
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(host);
        return () => observer.disconnect();
    }, []);
    const size =
        story.size.mode === 'automatic'
            ? undefined
            : canvasSize(story.size, room, { width: 0, height: 0 });
    return { ref, size };
}

interface StoryFrameProps {
    story: Story;
    cursor: StoryCursor;
    live: LivePoint;
    onNavigate(id: Id): void;
    onMove?(from: number, to: number): void;
    // Editor tools under the navigator: caption, Update, Revert
    toolbar?: ReactNode;
    // What the canvas shows when the story has no points
    empty: ReactNode;
}

export function StoryFrame({
    story,
    cursor,
    live,
    onNavigate,
    onMove,
    toolbar,
    empty,
}: StoryFrameProps) {
    const { ref, size } = useFrameSize(story);
    const { point } = cursor;
    return (
        <div className="dm-story-frame" data-testid="story-frame">
            {story.showTitle ? (
                <h2 className="dm-story-title" data-testid="story-title">
                    {story.name}
                </h2>
            ) : null}
            <Navigator
                story={story}
                index={cursor.index}
                onSelect={cursor.select}
                onMove={onMove}
                dirty={onMove ? live.dirty : undefined}
            />
            {toolbar}
            <div ref={ref} className="dm-story-stage" data-sized={size !== undefined}>
                <div
                    className="dm-story-canvas"
                    style={size ? { width: size.width, height: size.height } : undefined}
                >
                    {point && live.store ? (
                        <PointCanvas
                            key={`${point.id}/${live.revision}`}
                            store={live.store}
                            point={point}
                            direction={cursor.direction}
                            onNavigate={onNavigate}
                        />
                    ) : (
                        <div className="dm-story-empty">{empty}</div>
                    )}
                </div>
            </div>
        </div>
    );
}
