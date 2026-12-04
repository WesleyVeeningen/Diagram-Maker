// The sheet on its drafting table: the chart for the sheet on screen, drawn by the renderer
// from the query result. Spec changes go through the pipeline (compile → DuckDB →
// assemble); the theme, a resize, hover and selection only redraw.
import { useCallback, useEffect, useRef, useState } from 'react';
import { analyticsOverlay } from '../../render/analytics/index.ts';
import { createChart, toSVG, type Chart, type Scene, type Size } from '../../render/index.ts';
import type { DataSource, Diagnostic, Sheet } from '../../spec/index.ts';
import { AnalyticsLayer, useAnalyticsUi } from '../analytics/index.ts';
import { useEditor } from '../context.ts';
import { HeaderDrill } from '../data-pane/HeaderDrill.tsx';
import { ParameterControls } from '../data-pane/ParameterControls.tsx';
import { today } from '../filters/model.ts';
import { Legend } from '../marks/index.ts';
import { createViewPipeline, type View, type ViewPipeline, type ViewState } from './pipeline.ts';
import { useDataSession } from './session.ts';
import type {} from './testHook.ts';
import { chartTheme, currentThemeMode, watchThemeMode } from './theme.ts';

function DiagnosticList({ diagnostics }: { diagnostics: Diagnostic[] }) {
    return (
        <ul className="dm-view-issues">
            {diagnostics.map((diagnostic, index) => (
                <li key={index} data-severity={diagnostic.severity}>
                    {diagnostic.message}
                </li>
            ))}
        </ul>
    );
}

// What goes over (or instead of) the chart
function ViewMessage({ state }: { state: ViewState }) {
    const errors = state.diagnostics.filter((d) => d.severity === 'error');
    const warnings = state.diagnostics.filter((d) => d.severity !== 'error');

    if (state.phase === 'empty') {
        return (
            <div className="dm-sheet-empty">
                <p className="dm-sheet-empty-title">Drag a field to Columns or Rows</p>
                <p>Dimensions split the view, measures give it an axis.</p>
            </div>
        );
    }

    // Can't draw this sheet. With an earlier view on screen this is a banner over it,
    // without one it takes the whole sheet.
    if (state.phase === 'invalid' || state.phase === 'failed') {
        const title =
            state.phase === 'invalid' ? 'This view can’t be drawn yet' : 'The query failed';
        return (
            <div
                className={state.view ? 'dm-view-callout' : 'dm-view-problem'}
                role="alert"
                data-testid="view-problem"
            >
                <p className="dm-view-callout-title">{title}</p>
                {state.phase === 'invalid' ? (
                    <DiagnosticList diagnostics={errors} />
                ) : (
                    <p className="dm-view-error">{state.error}</p>
                )}
                {state.view ? (
                    <p className="dm-view-note">Showing the last view that worked.</p>
                ) : null}
            </div>
        );
    }

    if (warnings.length > 0) {
        return (
            <div className="dm-view-callout is-warning" role="status">
                <DiagnosticList diagnostics={warnings} />
            </div>
        );
    }
    return null;
}

export function SheetView({ sheet, dataSource }: { sheet: Sheet; dataSource: DataSource }) {
    const session = useDataSession();
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<Chart | null>(null);
    const pipelineRef = useRef<ViewPipeline | null>(null);
    const [state, setState] = useState<ViewState>({
        phase: 'empty',
        diagnostics: [],
        revision: 0,
    });
    const [size, setSize] = useState<Size | null>(null);
    const parameters = useEditor((s) => s.workbook.parameters);
    // The scene on screen and what it was drawn from, for the legends beside the sheet
    const [drawing, setDrawing] = useState<{ scene: Scene; input: View['input'] } | null>(null);

    // One pipeline for the life of the editor's sheet area
    useEffect(() => {
        const pipeline = createViewPipeline({
            query: (sql, signal) => session.query(sql, signal),
            onChange: setState,
        });
        pipelineRef.current = pipeline;
        return () => {
            pipeline.dispose();
            pipelineRef.current = null;
        };
    }, [session]);

    // A new spec: recompile and query. Relative date filters count from today.
    useEffect(() => {
        pipelineRef.current?.update(sheet, dataSource, parameters, today());
    }, [sheet, dataSource, parameters, session]);

    // The chart: made once, follows the theme, measures its box
    useEffect(() => {
        const host = hostRef.current!;
        const chart = createChart(host, {
            theme: chartTheme(currentThemeMode()),
            // Right-click on a reference line or trend line: its Edit / Remove menu
            onAnnotationMenu: (annotation, at) =>
                useAnalyticsUi.setState({
                    menu: { itemId: annotation.item, x: at.x, y: at.y },
                }),
        });
        chartRef.current = chart;
        const stopTheme = watchThemeMode((mode) => chart.setTheme(chartTheme(mode)));
        const observer = new ResizeObserver(([entry]) => {
            const { width, height } = entry.contentRect;
            setSize((old) =>
                old && old.width === Math.floor(width) && old.height === Math.floor(height)
                    ? old
                    : { width: Math.floor(width), height: Math.floor(height) },
            );
        });
        observer.observe(host);
        return () => {
            observer.disconnect();
            stopTheme();
            chart.destroy();
            chartRef.current = null;
        };
    }, []);

    // Draw the current view at the current size. Selection lives in the chart and is
    // kept by mark value, so it survives a requery.
    const view = state.view;
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart || !view || !size || size.width === 0 || size.height === 0) return;
        const scene = chart.render(
            view.input.layout,
            view.input.rows,
            view.input.encoding,
            size,
            analyticsOverlay(view.analytics),
        );
        setDrawing({ scene, input: view.input });
    }, [view, size]);

    // A different sheet starts with nothing selected
    useEffect(() => {
        chartRef.current?.setSelection([]);
    }, [sheet.id]);

    useEffect(() => {
        if (!navigator.webdriver) return;
        window.__dmView = {
            state: () => pipelineRef.current!.state,
            scene: () => chartRef.current?.scene ?? null,
            selection: () => chartRef.current?.selection ?? [],
            svg: () => {
                const scene = chartRef.current?.scene;
                return scene ? toSVG(scene) : '';
            },
        };
        return () => {
            delete window.__dmView;
        };
    }, []);

    // Headers drawn last, for the drill + / − (src/ui/data-pane)
    const sceneOf = useCallback(() => chartRef.current?.scene ?? null, []);

    // Only a view that is still about this sheet and its shelves is drawn
    const drawn = view !== undefined && state.phase !== 'empty';

    return (
        <div className="dm-sheet-wrap">
            <article className="dm-sheet" aria-labelledby="sheet-title">
                <header className="dm-sheet-head">
                    <h2 id="sheet-title">{sheet.name}</h2>
                    <p>{dataSource.name}</p>
                </header>
                <div
                    className="dm-view"
                    data-phase={state.phase}
                    data-revision={state.revision}
                    aria-busy={state.phase === 'loading'}
                    data-testid="view"
                >
                    <div className="dm-view-progress" aria-hidden="true" />
                    <div
                        ref={hostRef}
                        className="dm-view-chart"
                        data-drawn={drawn}
                        role="group"
                        aria-label={`${sheet.name} chart`}
                        data-testid="chart"
                    />
                    <ViewMessage state={state} />
                    {drawn ? (
                        <HeaderDrill
                            sheet={sheet}
                            dataSource={dataSource}
                            host={hostRef}
                            scene={sceneOf}
                        />
                    ) : null}
                    <AnalyticsLayer
                        sheet={sheet}
                        dataSource={dataSource}
                        input={drawn ? view?.input : undefined}
                    />
                </div>
            </article>
            {drawn && drawing ? (
                <Legend
                    scene={drawing.scene}
                    rows={drawing.input.rows}
                    encoding={drawing.input.encoding}
                    onHighlight={(keys) => chartRef.current?.setHighlight(keys)}
                />
            ) : null}
            <ParameterControls />
        </div>
    );
}
