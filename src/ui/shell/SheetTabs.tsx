// Sheet tabs under the view. Switching tabs is not an undo step; adding a sheet is.
import type { KeyboardEvent } from 'react';
import { addSheetCommand } from '../commands.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from './Icon.tsx';

export function SheetTabs() {
    const store = useEditorStore();
    const sheets = useEditor((s) => s.workbook.sheets);
    const activeId = useEditor((s) => s.activeId);
    const dataSourceId = useEditor((s) => s.workbook.dataSources[0]?.id);

    // Arrow keys move between tabs, like any tab list
    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const at = sheets.findIndex((sheet) => sheet.id === activeId);
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const next = sheets[(at + step + sheets.length) % sheets.length];
        if (!next) return;
        event.preventDefault();
        store.getState().setActive(next.id);
        document.getElementById(`tab-${next.id}`)?.focus();
    }

    return (
        <nav className="dm-tabs" aria-label="Sheets">
            <div role="tablist" aria-label="Sheets" className="dm-tablist" onKeyDown={onKeyDown}>
                {sheets.map((sheet) => {
                    const active = sheet.id === activeId;
                    return (
                        <button
                            key={sheet.id}
                            id={`tab-${sheet.id}`}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            tabIndex={active ? 0 : -1}
                            className="dm-tab"
                            onClick={() => store.getState().setActive(sheet.id)}
                        >
                            <Icon name="sheet" size={14} />
                            {sheet.name}
                        </button>
                    );
                })}
            </div>
            {dataSourceId ? (
                <button
                    type="button"
                    className="dm-btn is-icon"
                    aria-label="Add sheet"
                    title="Add sheet"
                    onClick={() => store.getState().dispatch(addSheetCommand(dataSourceId))}
                >
                    <Icon name="plus" />
                </button>
            ) : null}
        </nav>
    );
}
