// Story icons and the New story button for the tab bar
import { useEditorStore } from '../ui/context.ts';
import { addStoryCommand } from './commands.ts';

// A frame with a play mark: a story plays its points in order. Drawn like ui/shell/Icon.
export function StoryIcon({ size = 16 }: { size?: number }) {
    return (
        <svg
            className="dm-icon"
            width={size}
            height={size}
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
        >
            <path d="M2.5 3.5h11v7.5h-11zM5.5 13.5h5M7 5.6v3.3l2.6-1.65z" />
        </svg>
    );
}

export function NewStoryButton() {
    const store = useEditorStore();
    return (
        <button
            type="button"
            className="dm-btn is-icon"
            aria-label="New story"
            title="New story"
            data-testid="new-story"
            onClick={() => store.getState().dispatch(addStoryCommand())}
        >
            <StoryIcon />
        </button>
    );
}

// Two overlapping pages: Duplicate point
export function DuplicateIcon() {
    return (
        <svg
            className="dm-icon"
            width={16}
            height={16}
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
        >
            <path d="M5.5 5.5h8v8h-8zM3 10.5h-.5v-8h8V3" />
        </svg>
    );
}
