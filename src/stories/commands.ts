// Undoable commands for stories, one per user action. Each wraps a pure helper from
// model.ts, so undo is the snapshot before it, like every other edit in the editor.
import type { Id, Workbook } from '../spec/index.ts';
import type { Command } from '../ui/store/editorStore.ts';
import {
    addPoint,
    addStory,
    captionPoint,
    duplicatePoint,
    getStory,
    movePoint,
    removePoint,
    removeStory,
    renameStory,
    setPointState,
    setStoryOptions,
    storiesOf,
    type NewPoint,
    type StoryOptions,
} from './model.ts';
import type { PointState } from './schema.ts';

export function addStoryCommand(): Command {
    return {
        label: 'New story',
        apply: (wb) => addStory(wb),
        select: (wb) => storiesOf(wb).at(-1)?.id,
    };
}

export function renameStoryCommand(storyId: Id, name: string): Command {
    return {
        label: `Rename to ${name}`,
        apply: (wb) => renameStory(wb, storyId, name),
        select: () => storyId,
    };
}

export function removeStoryCommand(workbook: Workbook, storyId: Id): Command {
    const name = getStory(workbook, storyId)?.name ?? storyId;
    return {
        label: `Delete ${name}`,
        apply: (wb) => removeStory(wb, storyId),
        // The tab next to it, rather than jumping back to the first one
        select: (wb) => {
            const at = workbook.order.indexOf(storyId);
            return wb.order[Math.min(at, wb.order.length - 1)];
        },
    };
}

export function storyOptionsCommand(storyId: Id, label: string, options: StoryOptions): Command {
    return {
        label,
        apply: (wb) => setStoryOptions(wb, storyId, options),
        select: () => storyId,
    };
}

export function addPointCommand(storyId: Id, point: NewPoint): Command {
    return {
        label: 'New story point',
        apply: (wb) => addPoint(wb, storyId, point),
        select: () => storyId,
    };
}

export function duplicatePointCommand(storyId: Id, pointId: Id): Command {
    return {
        label: 'Duplicate story point',
        apply: (wb) => duplicatePoint(wb, storyId, pointId),
        select: () => storyId,
    };
}

export function movePointCommand(storyId: Id, from: number, to: number): Command {
    return {
        label: 'Move story point',
        apply: (wb) => movePoint(wb, storyId, from, to),
        select: () => storyId,
    };
}

export function removePointCommand(storyId: Id, pointId: Id): Command {
    return {
        label: 'Delete story point',
        apply: (wb) => removePoint(wb, storyId, pointId),
        select: () => storyId,
    };
}

// Typing a caption is one undo step per pause, not one per key
export function captionPointCommand(storyId: Id, pointId: Id, caption: string): Command {
    return {
        label: 'Edit caption',
        mergeKey: `story-caption:${storyId}:${pointId}`,
        apply: (wb) => captionPoint(wb, storyId, pointId, caption),
        select: () => storyId,
    };
}

// "Update": keep the view as it is now in the point
export function updatePointCommand(storyId: Id, pointId: Id, state: PointState): Command {
    return {
        label: 'Update story point',
        apply: (wb) => setPointState(wb, storyId, pointId, state),
        select: () => storyId,
    };
}

// The tab bar's rename and delete for a story tab
export interface TabCommands {
    rename(name: string): Command;
    remove(workbook: Workbook): Command;
    canRemove: boolean;
}

export function storyTabCommands(storyId: Id): TabCommands {
    return {
        rename: (name) => renameStoryCommand(storyId, name),
        remove: (workbook) => removeStoryCommand(workbook, storyId),
        canRemove: true,
    };
}
