// The editor: top bar, data pane, Pages / Filters / Marks cards, shelves, the sheet,
// sheet tabs and status bar, laid out on the grid from docs/design.md. Before any data is
// open, the landing (src/ui/canvas) takes the work area.
import '../theme/tokens.css';
import '../theme/base.css';
import '../editor.css';
import '../canvas/canvas.css';
import '../marks/marks.css';
import { useEffect, useState } from 'react';
import { createWorkbook } from '../../spec/index.ts';
import { getStory, StoryEditor } from '../../stories/index.ts';
import { ConnectPane, FileDropOverlay, Landing } from '../canvas/Landing.tsx';
import { SheetView } from '../canvas/SheetView.tsx';
import { createDataSession, DataSessionContext, type DataSession } from '../canvas/session.ts';
import { EditorContext, useEditor, useEditorStore } from '../context.ts';
import { DashboardEditor } from '../dashboard/DashboardEditor.tsx';
import { DragLayer } from '../dnd/DragLayer.tsx';
import { FilterDialogProvider, QuickFilters } from '../filters/index.ts';
import { activeSheet, sheetSource } from '../lookups.ts';
import { MarksCard } from '../marks/index.ts';
import { bindShortcuts } from '../shortcuts.ts';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { DataPane } from './DataPane.tsx';
import { SheetTabs } from './SheetTabs.tsx';
import { FiltersCard, PagesCard, ShelfRow } from './Shelves.tsx';
import { SpecPanel } from './SpecPanel.tsx';
import { StatusBar } from './StatusBar.tsx';
import { TopBar } from './TopBar.tsx';

function Editor() {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const [specOpen, setSpecOpen] = useState(false);

    useEffect(() => bindShortcuts(window, store), [store]);

    const sheet = activeSheet(workbook, activeId);
    const dataSource = sheet ? sheetSource(workbook, sheet) : workbook.dataSources[0];
    const dashboard = workbook.dashboards.find((d) => d.id === activeId);
    const story = getStory(workbook, activeId);

    return (
        <DragLayer>
            <div className={specOpen ? 'dm-app has-spec' : 'dm-app'}>
                <TopBar specOpen={specOpen} onToggleSpec={() => setSpecOpen((open) => !open)} />
                {story ? (
                    <StoryEditor key={story.id} story={story} />
                ) : dashboard ? (
                    <DashboardEditor key={dashboard.id} dashboard={dashboard} />
                ) : dataSource ? (
                    <DataPane dataSource={dataSource} />
                ) : (
                    <ConnectPane />
                )}
                {dashboard || story ? null : sheet && dataSource ? (
                    <FilterDialogProvider sheet={sheet} dataSource={dataSource}>
                        <div className="dm-cards" aria-label="Pages, filters and marks">
                            <PagesCard sheet={sheet} dataSource={dataSource} />
                            <FiltersCard sheet={sheet} dataSource={dataSource} />
                            <MarksCard sheet={sheet} dataSource={dataSource} />
                        </div>
                        <main className="dm-work">
                            <ShelfRow sheet={sheet} dataSource={dataSource} shelf="columns" />
                            <ShelfRow sheet={sheet} dataSource={dataSource} shelf="rows" />
                            <div className="dm-work-body">
                                <SheetView sheet={sheet} dataSource={dataSource} />
                                <QuickFilters sheet={sheet} dataSource={dataSource} />
                            </div>
                        </main>
                    </FilterDialogProvider>
                ) : dataSource ? (
                    <main className="dm-work" />
                ) : (
                    <Landing />
                )}
                {specOpen ? <SpecPanel onClose={() => setSpecOpen(false)} /> : null}
                <SheetTabs />
                <StatusBar sheet={sheet} dataSource={dataSource} />
                <FileDropOverlay />
            </div>
        </DragLayer>
    );
}

// Without a session there is no DuckDB: the editor still works, opening a file fails
function noEngine(): Promise<never> {
    return Promise.reject(new Error('No data engine in this editor'));
}

interface EditorShellProps {
    store?: EditorStore;
    // Where files are opened and views are queried. App passes the DuckDB one.
    session?: DataSession;
}

export function EditorShell({ store, session }: EditorShellProps) {
    // One store and one data session per mounted editor, made once. It opens empty: the
    // landing asks for a file.
    const [editorStore] = useState(() => store ?? createEditorStore(createWorkbook()));
    const [dataSession] = useState(() => session ?? createDataSession(noEngine));
    return (
        <EditorContext.Provider value={editorStore}>
            <DataSessionContext.Provider value={dataSession}>
                <Editor />
            </DataSessionContext.Provider>
        </EditorContext.Provider>
    );
}
