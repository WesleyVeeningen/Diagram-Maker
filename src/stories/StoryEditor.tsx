// The story editor: a pane with the sheets and dashboards to add as points and the story's
// options, and the story itself in the work area, its current point live. Every change to
// the story is one command on the editor store, so it is one undo step.
import '../ui/dashboard/dashboard.css';
import '../ui/filters/filters.css';
import '../viewer/viewer.css';
import './stories.css';
import { useEffect, useRef } from 'react';
import { presetOf, sizePresets } from '../dashboard/index.ts';
import type { DashboardSize, Id } from '../spec/index.ts';
import { useEditor, useEditorStore } from '../ui/context.ts';
import { Icon } from '../ui/shell/Icon.tsx';
import {
    addPointCommand,
    captionPointCommand,
    duplicatePointCommand,
    movePointCommand,
    removePointCommand,
    storyOptionsCommand,
    updatePointCommand,
} from './commands.ts';
import { useLivePoint } from './useLivePoint.ts';
import { pointTargets } from './model.ts';
import { DuplicateIcon } from './tabs.tsx';
import { navigatorStyles, type NavigatorStyle, type Story } from './schema.ts';
import { StoryFrame } from './StoryFrame.tsx';
import { useStoryCursor } from './useStoryCursor.ts';

const styleNames: Record<NavigatorStyle, string> = {
    captions: 'Captions',
    numbers: 'Numbers',
    dots: 'Dots',
    arrows: 'Arrows',
};

function StoryPane({ story, onAdd }: { story: Story; onAdd(target: Id): void }) {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const options = pointTargets(workbook);
    const dispatch = store.getState().dispatch;
    const size = story.size;
    const preset = presetOf(size);

    function setSize(next: DashboardSize, label: string) {
        dispatch(storyOptionsCommand(story.id, label, { size: next }));
    }

    return (
        <aside className="dm-data dm-dash-pane" aria-label="Story" data-testid="story-pane">
            <section className="dm-dash-section" aria-labelledby="story-add">
                <h2 id="story-add" className="dm-caps">
                    New story point
                </h2>
                <p className="dm-dash-note">
                    Adds the sheet or dashboard after the point on screen.
                </p>
                {options.length > 0 ? (
                    <ul className="dm-dash-list">
                        {options.map((target) => (
                            <li key={target.id}>
                                <button
                                    type="button"
                                    className="dm-dash-entry dm-story-add"
                                    onClick={() => onAdd(target.id)}
                                    data-testid={`story-add-${target.id}`}
                                    title={`Add ${target.name} as a story point`}
                                >
                                    <Icon
                                        name={target.kind === 'dashboard' ? 'dashboard' : 'sheet'}
                                        size={14}
                                    />
                                    <span className="dm-field-name">{target.name}</span>
                                    <Icon name="plus" size={12} className="dm-story-add-plus" />
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="dm-dash-note">Make a sheet first.</p>
                )}
            </section>
            <section className="dm-dash-section" aria-labelledby="story-options">
                <h2 id="story-options" className="dm-caps">
                    Story
                </h2>
                <label className="dm-dash-check">
                    <input
                        type="checkbox"
                        checked={story.showTitle}
                        onChange={() =>
                            dispatch(
                                storyOptionsCommand(
                                    story.id,
                                    story.showTitle ? 'Hide story title' : 'Show story title',
                                    { showTitle: !story.showTitle },
                                ),
                            )
                        }
                        data-testid="story-show-title"
                    />
                    Show title
                </label>
                <label className="dm-dash-number dm-story-option">
                    <span>Navigator</span>
                    <select
                        className="dm-dash-select"
                        value={story.navigator}
                        onChange={(event) => {
                            const style = event.target.value as NavigatorStyle;
                            dispatch(
                                storyOptionsCommand(story.id, `Navigator: ${styleNames[style]}`, {
                                    navigator: style,
                                }),
                            );
                        }}
                        data-testid="story-navigator"
                    >
                        {navigatorStyles.map((style) => (
                            <option key={style} value={style}>
                                {styleNames[style]}
                            </option>
                        ))}
                    </select>
                </label>
            </section>
            <section className="dm-dash-section" aria-labelledby="story-size">
                <h2 id="story-size" className="dm-caps">
                    Size
                </h2>
                <div className="dm-segmented" role="radiogroup" aria-label="Size mode">
                    {(['automatic', 'fixed'] as const).map((mode) => (
                        <button
                            key={mode}
                            type="button"
                            role="radio"
                            aria-checked={size.mode === mode}
                            onClick={() => {
                                if (mode === size.mode) return;
                                if (mode === 'automatic')
                                    setSize({ mode }, 'Story size: Automatic');
                                else
                                    setSize(
                                        { mode, width: 1024, height: 768 },
                                        'Story size: Fixed',
                                    );
                            }}
                        >
                            {mode === 'automatic' ? 'Automatic' : 'Fixed'}
                        </button>
                    ))}
                </div>
                {size.mode === 'fixed' ? (
                    <select
                        className="dm-dash-select"
                        aria-label="Preset"
                        value={preset?.id ?? 'custom'}
                        onChange={(event) => {
                            const next = sizePresets.find((p) => p.id === event.target.value);
                            if (next)
                                setSize(
                                    { mode: 'fixed', width: next.width, height: next.height },
                                    `Story size: ${next.name}`,
                                );
                        }}
                    >
                        {sizePresets.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.width} × {p.height})
                            </option>
                        ))}
                        {preset ? null : <option value="custom">Custom</option>}
                    </select>
                ) : (
                    <p className="dm-dash-note">The story fills the window it is shown in.</p>
                )}
            </section>
        </aside>
    );
}

export function StoryEditor({ story }: { story: Story }) {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const cursor = useStoryCursor(story);
    const live = useLivePoint(workbook, cursor.point);
    const { point, index } = cursor;
    const dispatch = store.getState().dispatch;

    // After an add or duplicate, show the new point: the one right after the current one
    const pending = useRef<'next'>(undefined);
    useEffect(() => {
        if (!pending.current) return;
        pending.current = undefined;
        cursor.select(index + 1);
    });

    function addAfter(target: Id) {
        if (dispatch(addPointCommand(story.id, { target, at: index + 1 }))) {
            if (story.points.length > 0) pending.current = 'next';
        }
    }

    function duplicate() {
        if (point && dispatch(duplicatePointCommand(story.id, point.id))) {
            pending.current = 'next';
        }
    }

    function update() {
        if (point && live.captured) {
            dispatch(updatePointCommand(story.id, point.id, live.captured));
        }
    }

    const toolbar = point ? (
        <div className="dm-story-tools" role="toolbar" aria-label="Story point">
            <label className="dm-story-caption-field">
                <span className="dm-visually-hidden">Caption</span>
                <input
                    className="dm-dash-select"
                    value={point.caption}
                    placeholder="Add a caption"
                    onChange={(event) =>
                        dispatch(captionPointCommand(story.id, point.id, event.target.value))
                    }
                    data-testid="story-caption"
                />
            </label>
            {live.dirty ? (
                <span className="dm-tag dm-story-status" role="status">
                    Changed
                </span>
            ) : null}
            <button
                type="button"
                className="dm-btn is-accent"
                disabled={!live.dirty}
                onClick={update}
                title="Keep the filters, parameters and highlights as they are now in this point"
                data-testid="story-update"
            >
                <Icon name="check" />
                Update
            </button>
            <button
                type="button"
                className="dm-btn"
                disabled={!live.dirty}
                onClick={live.revert}
                title="Go back to what this point keeps"
                data-testid="story-revert"
            >
                <Icon name="undo" />
                Revert
            </button>
            <span className="dm-sep" aria-hidden="true" />
            <button
                type="button"
                className="dm-btn is-icon"
                aria-label="Duplicate point"
                title="Duplicate point"
                onClick={duplicate}
                data-testid="story-duplicate"
            >
                <DuplicateIcon />
            </button>
            <button
                type="button"
                className="dm-btn is-icon"
                aria-label="Delete point"
                title="Delete point"
                onClick={() => dispatch(removePointCommand(story.id, point.id))}
                data-testid="story-delete"
            >
                <Icon name="close" />
            </button>
        </div>
    ) : null;

    return (
        <>
            <StoryPane story={story} onAdd={addAfter} />
            <section className="dm-story-work" aria-label={story.name} data-testid="story-editor">
                <StoryFrame
                    story={story}
                    cursor={cursor}
                    live={live}
                    toolbar={toolbar}
                    onMove={(from, to) => dispatch(movePointCommand(story.id, from, to))}
                    onNavigate={(id) => {
                        // A go-to inside the story shows that point when the story has one
                        const at = story.points.findIndex((p) => p.target === id);
                        if (at !== -1) cursor.select(at);
                        else store.getState().setActive(id);
                    }}
                    empty={
                        <>
                            <p className="dm-story-empty-title">This story has no points yet</p>
                            <p className="dm-dash-note">
                                Add a sheet or dashboard from the pane on the left. Each point keeps
                                its own filters, parameters and highlights.
                            </p>
                        </>
                    }
                />
            </section>
        </>
    );
}
