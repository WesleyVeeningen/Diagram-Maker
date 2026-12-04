// Which story point is on screen
import { useState } from 'react';
import type { Id } from '../spec/index.ts';
import type { Story, StoryPoint } from './schema.ts';

export interface StoryCursor {
    index: number;
    point: StoryPoint | undefined;
    // -1 back, 1 forward, 0 neither (first show, a deleted point)
    direction: -1 | 0 | 1;
    select(index: number): void;
    selectId(id: Id): void;
}

// The point on screen, by id, so it stays put when points are added or moved. When it is
// gone (deleted, undone), the one before its place takes over.
export function useStoryCursor(story: Story): StoryCursor {
    const [state, setState] = useState<{ id?: Id; at: number; direction: -1 | 0 | 1 }>({
        id: story.points[0]?.id,
        at: 0,
        direction: 0,
    });
    const found = story.points.findIndex((p) => p.id === state.id);
    // Keep its place up to date as points move, for when it disappears
    if (found !== -1 && found !== state.at) setState({ ...state, at: found });
    // Gone: the point before it, so undoing an add goes back to where you were
    const index =
        found !== -1 ? found : Math.max(0, Math.min(state.at - 1, story.points.length - 1));
    const point = story.points[index];

    const select = (next: number) => {
        const target = story.points[next];
        if (!target || target.id === point?.id) return;
        setState({ id: target.id, at: next, direction: next > index ? 1 : -1 });
    };
    return {
        index,
        point,
        direction: found === -1 ? 0 : state.direction,
        select,
        selectId: (id) => select(story.points.findIndex((p) => p.id === id)),
    };
}
