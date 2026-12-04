// One chart in the viewer: the same pipeline as the editor (compile → DuckDB → assemble →
// renderer), with the workbook's parameters, so parameter controls move it. On a dashboard
// its selections and hovers go to the zone mark stream, where actions pick them up.
import { useEffect, useRef, useState } from 'react';
import { createChart, type Chart, type MarkKey, type Scene, type Size } from '../render/index.ts';
import type { DataSource, Id, Sheet } from '../spec/index.ts';
import { useDataSession } from '../ui/canvas/session.ts';
import {
    createViewPipeline,
    type View,
    type ViewPipeline,
    type ViewState,
} from '../ui/canvas/pipeline.ts';
import { chartTheme, currentThemeMode, watchThemeMode } from '../ui/canvas/theme.ts';
import { useEditor } from '../ui/context.ts';
import { emitZoneMarkEvent } from '../ui/dashboard/events.ts';
import { dashboardHook } from '../ui/dashboard/testHook.ts';
import { useActionHighlight, zoneMarks } from '../ui/dashboard/zoneActions.ts';
import { today } from '../ui/filters/model.ts';

function message(state: ViewState): string | undefined {
    if (state.phase === 'empty') return 'This sheet is empty';
    if (state.phase === 'invalid' && !state.view) return 'This sheet can’t be drawn';
    if (state.phase === 'failed' && !state.view) return 'The query failed';
    return undefined;
}

// What a chart drew, for a legend somewhere else on the page
export interface Drawing {
    scene: Scene;
    input: View['input'];
    highlight(keys: MarkKey[]): void;
}

interface ViewerChartProps {
    sheet: Sheet;
    dataSource: DataSource;
    // Where the chart sits: a dashboard zone, or the sheet on its own tab
    zoneId: Id;
    dashboardId?: Id;
    title?: boolean;
    onDrawn?(drawing: Drawing | null): void;
}

export function ViewerChart({
    sheet,
    dataSource,
    zoneId,
    dashboardId,
    title,
    onDrawn,
}: ViewerChartProps) {
    const session = useDataSession();
    const parameters = useEditor((s) => s.workbook.parameters);
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<Chart | null>(null);
    const pipelineRef = useRef<ViewPipeline | null>(null);
    const [state, setState] = useState<ViewState>({ phase: 'empty', diagnostics: [], revision: 0 });
    const [size, setSize] = useState<Size | null>(null);
    // Read by the chart callbacks, which outlive a render
    const ids = useRef({ dashboardId, zoneId, sheetId: sheet.id });
    const drawnRef = useRef(onDrawn);
    useEffect(() => {
        ids.current = { dashboardId, zoneId, sheetId: sheet.id };
        drawnRef.current = onDrawn;
    });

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

    useEffect(() => {
        pipelineRef.current?.update(sheet, dataSource, parameters, today());
    }, [sheet, dataSource, parameters, session]);

    useEffect(() => {
        const host = hostRef.current!;
        // Marks only reach the action stream on a dashboard; a sheet tab has no actions
        const emit = (
            kind: 'select' | 'hover',
            keys: Parameters<typeof emitZoneMarkEvent>[0]['keys'],
        ) => {
            const { dashboardId: dashboard, zoneId: zone, sheetId } = ids.current;
            if (dashboard)
                emitZoneMarkEvent({
                    kind,
                    dashboardId: dashboard,
                    zoneId: zone,
                    sheetId,
                    keys,
                    // The marks as field values, for dashboard actions (#28)
                    ...zoneMarks(pipelineRef.current?.state.view, chartRef.current, keys),
                });
        };
        const chart = createChart(host, {
            theme: chartTheme(currentThemeMode()),
            onSelectionChange: (keys) => emit('select', keys),
            onHover: (mark) => emit('hover', mark ? [mark.key] : []),
        });
        chartRef.current = chart;
        const stopTheme = watchThemeMode((mode) => chart.setTheme(chartTheme(mode)));
        const observer = new ResizeObserver(([entry]) => {
            const width = Math.floor(entry.contentRect.width);
            const height = Math.floor(entry.contentRect.height);
            setSize((old) =>
                old && old.width === width && old.height === height ? old : { width, height },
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

    const view = state.view;
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart || !view || !size || size.width === 0 || size.height === 0) return;
        const scene = chart.render(view.input.layout, view.input.rows, view.input.encoding, size);
        drawnRef.current?.({
            scene,
            input: view.input,
            highlight: (keys) => chartRef.current?.setHighlight(keys),
        });
    }, [view, size]);

    useEffect(() => () => drawnRef.current?.(null), []);

    // Highlights from dashboard actions aimed at this sheet (#28)
    useActionHighlight(sheet.id, chartRef, dashboardId ? view : undefined, size);

    // e2e tests read what each chart drew, the same hook the dashboard editor fills
    useEffect(() => {
        const hook = dashboardHook();
        if (!hook) return;
        hook.zones.set(zoneId, {
            sheetId: sheet.id,
            state: () =>
                pipelineRef.current?.state ?? { phase: 'empty', diagnostics: [], revision: 0 },
            scene: () => chartRef.current?.scene ?? null,
        });
        return () => {
            hook.zones.delete(zoneId);
        };
    }, [zoneId, sheet.id]);

    const drawn = view !== undefined && state.phase !== 'empty';
    const note = message(state);

    return (
        <div className="dm-zone-sheet">
            {title ? <h3 className="dm-zone-title">{sheet.name}</h3> : null}
            <div
                className="dm-view dm-zone-view"
                data-phase={state.phase}
                aria-busy={state.phase === 'loading'}
                data-testid="viewer-chart"
            >
                <div className="dm-view-progress" aria-hidden="true" />
                <div
                    ref={hostRef}
                    className="dm-view-chart"
                    data-drawn={drawn}
                    role="group"
                    aria-label={`${sheet.name} chart`}
                />
                {note ? <p className="dm-zone-message">{note}</p> : null}
            </div>
        </div>
    );
}
