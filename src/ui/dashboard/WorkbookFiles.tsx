// Save and Open for .dmw workbooks (src/workbook): the spec as JSON, no data. Opening one
// replaces the workbook as one undo step, so a wrong file is one Undo away. The data stays
// in the session: open the data file first, then the workbook that uses it.
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { download } from '../../export/download.ts';
import { validate, type Workbook } from '../../spec/index.ts';
import { Problems } from '../../viewer/Problems.tsx';
import { openWorkbook, saveWorkbook } from '../../workbook/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { modKey } from '../shortcuts.ts';
import type { Command } from '../store/editorStore.ts';
import { testing } from './testHook.ts';

function openWorkbookCommand(workbook: Workbook, fileName: string): Command {
    return {
        label: `Open ${fileName}`,
        apply: () => workbook,
        select: (wb) => wb.order[0],
    };
}

// "Sales overview.dmw" from the first dashboard, else the first sheet
function fileNameFor(workbook: Workbook): string {
    const name = workbook.dashboards[0]?.name ?? workbook.sheets[0]?.name ?? 'Workbook';
    return `${name}.dmw`;
}

export function WorkbookFiles() {
    const store = useEditorStore();
    const hasWork = useEditor((s) => s.workbook.sheets.length > 0);
    const inputRef = useRef<HTMLInputElement>(null);
    const [problem, setProblem] = useState<string>();
    // After a file opens (with problems or not) the editor shows what validate() finds, kept
    // up to date as the workbook changes, so fixing a problem or undoing the open clears it.
    // `opens` counts the files opened, so each one starts with the list closed.
    const [opens, setOpens] = useState(0);
    const workbook = useEditor((s) => s.workbook);
    const diagnostics = useMemo(() => (opens > 0 ? validate(workbook) : []), [opens, workbook]);

    function save() {
        const workbook = store.getState().workbook;
        const blob = new Blob([saveWorkbook(workbook)], { type: 'application/json' });
        download(blob, fileNameFor(workbook));
    }

    async function onFile(event: ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        const result = openWorkbook(await file.text());
        if (!result.ok) {
            setProblem(result.diagnostics[0]?.message ?? 'This file can’t be opened');
            return;
        }
        setProblem(undefined);
        setOpens((count) => count + 1);
        const current = store.getState().workbook;
        const loaded = new Set(current.dataSources.map((d) => d.id));
        const missing = result.value.dataSources.filter((d) => !loaded.has(d.id));
        store.getState().dispatch(openWorkbookCommand(result.value, file.name));
        if (missing.length > 0) {
            setProblem(`Open ${missing.map((d) => d.name).join(', ')} to see the data`);
        }
    }

    // Mod+S saves, Mod+O opens
    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            const mod = event.metaKey || event.ctrlKey;
            if (!mod || event.altKey || event.shiftKey) return;
            const key = event.key.toLowerCase();
            if (key === 's' && store.getState().workbook.sheets.length > 0) {
                event.preventDefault();
                save();
            } else if (key === 'o') {
                event.preventDefault();
                inputRef.current?.click();
            }
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    });

    // e2e tests reach the store through here (see testHook.ts)
    useEffect(() => {
        if (!testing) return;
        window.__dmEditor = store;
        return () => {
            delete window.__dmEditor;
        };
    }, [store]);

    return (
        <div className="dm-files" role="group" aria-label="Workbook file">
            {problem ? (
                <span className="dm-files-problem" role="status" title={problem}>
                    {problem}
                </span>
            ) : null}
            <Problems key={opens} diagnostics={diagnostics} testId="open-problems" />
            <label className="dm-btn" title={`Open a .dmw workbook (${modKey}O)`}>
                Open
                <input
                    ref={inputRef}
                    type="file"
                    accept=".dmw,application/json"
                    className="dm-visually-hidden"
                    data-testid="open-workbook-input"
                    onChange={onFile}
                />
            </label>
            <button
                type="button"
                className="dm-btn"
                onClick={save}
                disabled={!hasWork}
                title={`Save as .dmw (${modKey}S)`}
                data-testid="save-workbook"
            >
                Save
            </button>
        </div>
    );
}
