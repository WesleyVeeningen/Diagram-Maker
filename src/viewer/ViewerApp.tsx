// The viewer page: opens what the link points at, then shows it read-only. Mounted by App
// instead of the editor when the address has ?wb= or #spec= (link.ts).
import '../ui/theme/tokens.css';
import '../ui/theme/base.css';
import '../ui/editor.css';
import '../ui/canvas/canvas.css';
import '../ui/dashboard/dashboard.css';
import '../ui/filters/filters.css';
import '../ui/marks/marks.css';
import './viewer.css';
import { useEffect, useState } from 'react';
import type { QueryEngine } from '../data/index.ts';
import type { Workbook } from '../spec/index.ts';
import { DataSessionContext, type DataSession } from '../ui/canvas/session.ts';
import { EditorContext } from '../ui/context.ts';
import { Icon } from '../ui/shell/Icon.tsx';
import { LogoMark } from '../ui/shell/LogoMark.tsx';
import { createEditorStore, type EditorStore } from '../ui/store/editorStore.ts';
import type { ViewerSource } from './link.ts';
import { openViewerWorkbook, type OpenedWorkbook, type OpenResult } from './load.ts';
import { sharedEngine, viewerSession } from './session.ts';
import { Viewer } from './Viewer.tsx';

type Phase =
    | { kind: 'loading' }
    | { kind: 'failed'; error: string }
    | { kind: 'ready'; opened: OpenedWorkbook; store: EditorStore };

// A shared dashboard opens on its first dashboard; a workbook of sheets on its first tab
function firstTab(workbook: Workbook): string | undefined {
    return (
        workbook.order.find((id) => workbook.dashboards.some((d) => d.id === id)) ??
        workbook.order[0]
    );
}

function editorUrl(): string {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    return url.toString();
}

function StatusCard({ phase }: { phase: Exclude<Phase, { kind: 'ready' }> }) {
    const failed = phase.kind === 'failed';
    return (
        <div className="dm-viewer dm-viewer-status-page">
            <header className="dm-top dm-viewer-top">
                <LogoMark />
                <h1 className="dm-visually-hidden">Diagram Maker</h1>
                <div className="dm-title">
                    <b>Shared workbook</b>
                    <span className="dm-tag">View only</span>
                </div>
            </header>
            <main className="dm-landing" data-testid="viewer-status">
                <div className="dm-landing-card" data-busy={!failed}>
                    <span className="dm-landing-glyph" aria-hidden="true">
                        <Icon name={failed ? 'close' : 'dashboard'} size={20} />
                    </span>
                    <h2>{failed ? 'This workbook can’t be opened' : 'Opening the workbook…'}</h2>
                    {failed ? (
                        <>
                            <p role="alert" data-testid="viewer-error">
                                {phase.error}
                            </p>
                            <a className="dm-btn" href={editorUrl()}>
                                Open the editor
                            </a>
                        </>
                    ) : (
                        <p role="status">
                            Downloading it and reading its data. It stays on this computer.
                        </p>
                    )}
                </div>
            </main>
        </div>
    );
}

const openings = new WeakMap<() => Promise<QueryEngine>, Promise<OpenResult>>();

interface ViewerAppProps {
    source: ViewerSource;
    // The DuckDB engine; tests pass their own
    startEngine(): Promise<QueryEngine>;
}

export function ViewerApp({ source, startEngine }: ViewerAppProps) {
    const [engine] = useState(() => sharedEngine(startEngine));
    const [session] = useState<DataSession>(() => viewerSession(engine));
    const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

    useEffect(() => {
        let live = true;
        // Once per engine: StrictMode runs this effect twice in development
        let opening = openings.get(engine);
        if (!opening) {
            opening = openViewerWorkbook(source, { engine, page: window.location.href });
            openings.set(engine, opening);
        }
        void opening.then((result) => {
            if (!live) return;
            if (!result.ok) {
                setPhase({ kind: 'failed', error: result.error });
                return;
            }
            const { workbook } = result.value;
            const store = createEditorStore(workbook, { activeId: firstTab(workbook) });
            setPhase({ kind: 'ready', opened: result.value, store });
        });
        return () => {
            live = false;
        };
    }, [source, engine]);

    if (phase.kind !== 'ready') return <StatusCard phase={phase} />;
    return (
        <EditorContext.Provider value={phase.store}>
            <DataSessionContext.Provider value={session}>
                <Viewer
                    title={phase.opened.title}
                    original={phase.opened.workbook}
                    diagnostics={phase.opened.diagnostics}
                />
            </DataSessionContext.Provider>
        </EditorContext.Provider>
    );
}
