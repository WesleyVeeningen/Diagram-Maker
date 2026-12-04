// The read-only viewer: a top bar, the sheet or dashboard on screen, and tabs. No data pane,
// shelves, cards or pill menus. What stays is what a reader needs: quick filters, parameter
// controls and dashboard actions. All of them change only this page's copy of the workbook;
// Reset puts it back the way the file has it.
import { useEffect, useState, type KeyboardEvent } from 'react';
import type { Diagnostic, Id, Sheet, Workbook } from '../spec/index.ts';
import { useEditor, useEditorStore } from '../ui/context.ts';
import { Icon } from '../ui/shell/Icon.tsx';
import { LogoMark } from '../ui/shell/LogoMark.tsx';
import { Legend } from '../ui/marks/index.ts';
import { FilterCard, ParameterControl } from './controls.tsx';
import { cardFilters } from './model.ts';
import { ViewerChart, type Drawing } from './ViewerChart.tsx';
import { ViewerDashboard } from './ViewerDashboard.tsx';

function currentTheme(): 'light' | 'dark' {
    const forced = document.documentElement.dataset.theme;
    if (forced === 'light' || forced === 'dark') return forced;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function ThemeButton() {
    const [theme, setTheme] = useState(currentTheme);
    return (
        <button
            type="button"
            className="dm-btn is-icon"
            onClick={() => {
                const next = theme === 'dark' ? 'light' : 'dark';
                document.documentElement.dataset.theme = next;
                setTheme(next);
            }}
            aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
    );
}

function Problems({ diagnostics }: { diagnostics: Diagnostic[] }) {
    const [open, setOpen] = useState(false);
    if (diagnostics.length === 0) return null;
    const errors = diagnostics.filter((d) => d.severity === 'error').length;
    return (
        <div className="dm-viewer-problems">
            <button
                type="button"
                className="dm-btn"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                data-testid="viewer-problems"
            >
                <span className="dm-viewer-dot" data-severity={errors > 0 ? 'error' : 'warning'} />
                {diagnostics.length === 1 ? '1 problem' : `${diagnostics.length} problems`}
            </button>
            {open ? (
                <ul className="dm-viewer-problem-list" role="status">
                    {diagnostics.map((d, i) => (
                        <li key={i} data-severity={d.severity}>
                            {d.message}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

function SheetPage({ sheet, workbook }: { sheet: Sheet; workbook: Workbook }) {
    const [drawing, setDrawing] = useState<Drawing | null>(null);
    const dataSource = workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!dataSource) {
        return (
            <main className="dm-viewer-work">
                <p className="dm-zone-message">This sheet’s data isn’t in the workbook</p>
            </main>
        );
    }
    const filters = cardFilters(sheet);
    const legends = drawing !== null && drawing.scene.legends.length > 0;
    const side = legends || filters.length > 0 || workbook.parameters.length > 0;
    return (
        <main className="dm-viewer-work dm-viewer-sheet" aria-label={sheet.name}>
            <article className="dm-viewer-sheet-card">
                <header className="dm-viewer-sheet-head">
                    <h2>{sheet.name}</h2>
                    <p>{dataSource.name}</p>
                </header>
                <ViewerChart
                    sheet={sheet}
                    dataSource={dataSource}
                    zoneId={`sheet:${sheet.id}`}
                    onDrawn={setDrawing}
                />
            </article>
            {side ? (
                <aside
                    className="dm-quick dm-viewer-side"
                    aria-label="Legends, filters and parameters"
                >
                    {drawing && legends ? (
                        <Legend
                            scene={drawing.scene}
                            rows={drawing.input.rows}
                            encoding={drawing.input.encoding}
                            onHighlight={drawing.highlight}
                        />
                    ) : null}
                    {filters.map((filter) => (
                        <FilterCard
                            key={filter.id}
                            sheet={sheet}
                            dataSource={dataSource}
                            filter={filter}
                        />
                    ))}
                    {workbook.parameters.map((parameter) => (
                        <ParameterControl key={parameter.id} parameter={parameter} />
                    ))}
                </aside>
            ) : null}
        </main>
    );
}

function Tabs() {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const order = workbook.order;

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const at = order.indexOf(activeId);
        const next =
            order[(at + (event.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length];
        if (!next) return;
        event.preventDefault();
        store.getState().setActive(next);
        document.getElementById(`viewer-tab-${next}`)?.focus();
    }

    return (
        <nav className="dm-tabs dm-viewer-tabs" aria-label="Sheets">
            <div role="tablist" aria-label="Sheets" className="dm-tablist" onKeyDown={onKeyDown}>
                {order.map((id) => {
                    const dashboard = workbook.dashboards.find((d) => d.id === id);
                    const name = dashboard?.name ?? workbook.sheets.find((s) => s.id === id)?.name;
                    if (name === undefined) return null;
                    const active = id === activeId;
                    return (
                        <button
                            key={id}
                            id={`viewer-tab-${id}`}
                            type="button"
                            role="tab"
                            className="dm-tab"
                            aria-selected={active}
                            tabIndex={active ? 0 : -1}
                            onClick={() => store.getState().setActive(id)}
                        >
                            <Icon name={dashboard ? 'dashboard' : 'sheet'} size={14} />
                            {name}
                        </button>
                    );
                })}
            </div>
        </nav>
    );
}

export function Viewer({
    title,
    original,
    diagnostics,
}: {
    title: string;
    // The workbook as the file has it, for Reset
    original: Workbook;
    diagnostics: Diagnostic[];
}) {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const changed = workbook !== original;

    useEffect(() => {
        document.title = `${title} · Diagram Maker`;
    }, [title]);

    const navigate = (id: Id) => store.getState().setActive(id);
    const dashboard = workbook.dashboards.find((d) => d.id === activeId);
    const sheet = workbook.sheets.find((s) => s.id === activeId);

    return (
        <div className="dm-viewer" data-testid="viewer">
            <header className="dm-top dm-viewer-top">
                <LogoMark />
                <h1 className="dm-visually-hidden">Diagram Maker</h1>
                <div className="dm-title">
                    <b data-testid="viewer-title">{title}</b>
                    <span className="dm-tag">View only</span>
                </div>
                <div className="dm-spacer" />
                <Problems diagnostics={diagnostics} />
                <button
                    type="button"
                    className="dm-btn"
                    disabled={!changed}
                    title="Put every filter and parameter back the way the workbook has them"
                    onClick={() =>
                        store.getState().dispatch({ label: 'Reset view', apply: () => original })
                    }
                    data-testid="viewer-reset"
                >
                    <Icon name="undo" />
                    Reset
                </button>
                <ThemeButton />
            </header>
            {dashboard ? (
                <ViewerDashboard
                    key={dashboard.id}
                    dashboard={dashboard}
                    workbook={workbook}
                    onNavigate={navigate}
                />
            ) : sheet ? (
                <SheetPage key={sheet.id} sheet={sheet} workbook={workbook} />
            ) : (
                <main className="dm-viewer-work">
                    <p className="dm-zone-message">This workbook has no sheets</p>
                </main>
            )}
            {workbook.order.length > 1 ? <Tabs /> : null}
        </div>
    );
}
