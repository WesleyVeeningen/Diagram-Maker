// Tabs under the view, one per sheet, dashboard and story (src/stories) in tab order. Switching tabs is not an
// undo step; adding, renaming and deleting are (src/ui/dashboard/WorkbookTab.tsx).
import type { KeyboardEvent } from 'react';
import { getStory, NewStoryButton, StoryIcon, storyTabCommands } from '../../stories/index.ts';
import { addSheetCommand } from '../commands.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { NewDashboardButton, WorkbookTab } from '../dashboard/WorkbookTab.tsx';
import { Icon } from './Icon.tsx';

export function SheetTabs() {
    const store = useEditorStore();
    const order = useEditor((s) => s.workbook.order);
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const dataSourceId = useEditor((s) => s.workbook.dataSources[0]?.id);

    // Arrow keys move between tabs, like any tab list
    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        if (!(event.target instanceof HTMLButtonElement)) return;
        const at = order.indexOf(activeId);
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const next = order[(at + step + order.length) % order.length];
        if (!next) return;
        event.preventDefault();
        store.getState().setActive(next);
        document.getElementById(`tab-${next}`)?.focus();
    }

    return (
        <nav className="dm-tabs" aria-label="Sheets">
            <div role="tablist" aria-label="Sheets" className="dm-tablist" onKeyDown={onKeyDown}>
                {order.map((id) => {
                    const story = getStory(workbook, id);
                    if (story) {
                        return (
                            <WorkbookTab
                                key={id}
                                id={id}
                                name={story.name}
                                kind="story"
                                active={id === activeId}
                                icon={<StoryIcon size={14} />}
                                commands={storyTabCommands(id)}
                            />
                        );
                    }
                    const dashboard = workbook.dashboards.find((d) => d.id === id);
                    const name = dashboard?.name ?? workbook.sheets.find((s) => s.id === id)?.name;
                    if (name === undefined) return null;
                    return (
                        <WorkbookTab
                            key={id}
                            id={id}
                            name={name}
                            kind={dashboard ? 'dashboard' : 'sheet'}
                            active={id === activeId}
                        />
                    );
                })}
            </div>
            {dataSourceId ? (
                <>
                    <button
                        type="button"
                        className="dm-btn is-icon"
                        aria-label="Add sheet"
                        title="Add sheet"
                        onClick={() => store.getState().dispatch(addSheetCommand(dataSourceId))}
                    >
                        <Icon name="plus" />
                    </button>
                    <NewDashboardButton />
                    <NewStoryButton />
                </>
            ) : null}
        </nav>
    );
}
