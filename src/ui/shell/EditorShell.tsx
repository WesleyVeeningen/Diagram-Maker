// The editor: top bar, data pane, Pages / Filters / Marks cards, shelves, the sheet,
// sheet tabs and status bar, laid out on the grid from docs/design.md.
import '../theme/tokens.css';
import '../theme/base.css';
import '../editor.css';
import { useEffect, useState } from 'react';
import { EditorContext, useEditor, useEditorStore } from '../context.ts';
import { DragLayer } from '../dnd/DragLayer.tsx';
import { activeSheet, sheetSource } from '../lookups.ts';
import { mockWorkbook } from '../mockWorkbook.ts';
import { bindShortcuts } from '../shortcuts.ts';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { DataPane } from './DataPane.tsx';
import { MarksCard } from './MarksCard.tsx';
import { SheetCanvas } from './SheetCanvas.tsx';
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

    return (
        <DragLayer>
            <div className={specOpen ? 'dm-app has-spec' : 'dm-app'}>
                <TopBar specOpen={specOpen} onToggleSpec={() => setSpecOpen((open) => !open)} />
                {dataSource ? <DataPane dataSource={dataSource} /> : <aside className="dm-data" />}
                {sheet && dataSource ? (
                    <>
                        <div className="dm-cards" aria-label="Pages, filters and marks">
                            <PagesCard sheet={sheet} dataSource={dataSource} />
                            <FiltersCard sheet={sheet} dataSource={dataSource} />
                            <MarksCard sheet={sheet} dataSource={dataSource} />
                        </div>
                        <main className="dm-work">
                            <ShelfRow sheet={sheet} dataSource={dataSource} shelf="columns" />
                            <ShelfRow sheet={sheet} dataSource={dataSource} shelf="rows" />
                            <SheetCanvas sheet={sheet} dataSource={dataSource} />
                        </main>
                    </>
                ) : (
                    <main className="dm-work" />
                )}
                {specOpen ? <SpecPanel onClose={() => setSpecOpen(false)} /> : null}
                <SheetTabs />
                <StatusBar sheet={sheet} dataSource={dataSource} />
            </div>
        </DragLayer>
    );
}

export function EditorShell({ store }: { store?: EditorStore }) {
    // One store per mounted editor, made once
    const [editorStore] = useState(() => store ?? createEditorStore(mockWorkbook()));
    return (
        <EditorContext.Provider value={editorStore}>
            <Editor />
        </EditorContext.Provider>
    );
}
