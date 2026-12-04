// The top bar: the name, undo and redo, swap Rows and Columns, Show Me, Open / Save / Share,
// theme and the spec panel.
import { useState } from 'react';
import { swapCommand } from '../commands.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { WorkbookFiles } from '../dashboard/WorkbookFiles.tsx';
import { ShowMeButton } from '../marks/index.ts';
import { ShareButton } from '../../viewer/ShareButton.tsx';
import { modKey } from '../shortcuts.ts';
import { Icon } from './Icon.tsx';
import { LogoMark } from './LogoMark.tsx';

function currentTheme(): 'light' | 'dark' {
    const forced = document.documentElement.dataset.theme;
    if (forced === 'light' || forced === 'dark') return forced;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

interface TopBarProps {
    specOpen: boolean;
    onToggleSpec(): void;
}

export function TopBar({ specOpen, onToggleSpec }: TopBarProps) {
    const store = useEditorStore();
    const undoLabel = useEditor((s) => s.history.past[s.history.past.length - 1]?.label);
    const redoLabel = useEditor((s) => s.history.future[0]?.label);
    const activeId = useEditor((s) => s.activeId);
    const hasSheet = useEditor((s) => s.workbook.sheets.some((sheet) => sheet.id === s.activeId));
    const dataSource = useEditor((s) => s.workbook.dataSources[0]);
    const [theme, setTheme] = useState(currentTheme);

    function toggleTheme() {
        const next = theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        setTheme(next);
    }

    return (
        <header className="dm-top">
            <LogoMark />
            <h1 className="dm-visually-hidden">Diagram Maker</h1>
            <div className="dm-title">
                <b>Untitled workbook</b>
                {dataSource ? <span className="dm-tag">{dataSource.name}</span> : null}
                {dataSource ? (
                    <span className="dm-meta">{dataSource.fields.length} fields · not saved</span>
                ) : null}
            </div>
            <div className="dm-tools" role="toolbar" aria-label="Edit">
                <button
                    type="button"
                    className="dm-btn is-icon"
                    onClick={() => store.getState().undo()}
                    disabled={!undoLabel}
                    aria-label={undoLabel ? `Undo ${undoLabel}` : 'Undo'}
                    title={undoLabel ? `Undo ${undoLabel} (${modKey}Z)` : 'Nothing to undo'}
                >
                    <Icon name="undo" />
                </button>
                <button
                    type="button"
                    className="dm-btn is-icon"
                    onClick={() => store.getState().redo()}
                    disabled={!redoLabel}
                    aria-label={redoLabel ? `Redo ${redoLabel}` : 'Redo'}
                    title={redoLabel ? `Redo ${redoLabel} (${modKey}⇧Z)` : 'Nothing to redo'}
                >
                    <Icon name="redo" />
                </button>
                <span className="dm-sep" aria-hidden="true" />
                <button
                    type="button"
                    className="dm-btn is-icon"
                    onClick={() => store.getState().dispatch(swapCommand(activeId))}
                    disabled={!hasSheet}
                    aria-label="Swap Rows and Columns"
                    title="Swap Rows and Columns"
                >
                    <Icon name="swap" />
                </button>
                <span className="dm-sep" aria-hidden="true" />
                <ShowMeButton />
            </div>
            <div className="dm-spacer" />
            <WorkbookFiles />
            <ShareButton />
            <button
                type="button"
                className="dm-btn is-icon"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
                title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
            <button
                type="button"
                className="dm-btn"
                aria-pressed={specOpen}
                onClick={onToggleSpec}
                data-testid="toggle-spec"
            >
                <Icon name="braces" />
                Spec
            </button>
        </header>
    );
}
