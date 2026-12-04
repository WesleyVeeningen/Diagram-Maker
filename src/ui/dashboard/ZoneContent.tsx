// What a dashboard tile shows. A sheet tile runs the same pipeline as the sheet editor
// (src/ui/canvas: compile → DuckDB → assemble → renderer), with the dashboard's shared
// query cache, so each distinct query runs once for the whole dashboard.
import { useEffect, useRef, useState } from 'react';
import { createChart, type Chart, type MarkKey, type Size } from '../../render/index.ts';
import type {
    DashboardItem,
    DataSource,
    Id,
    Parameter,
    Sheet,
    Workbook,
} from '../../spec/index.ts';
import { createViewPipeline, type ViewPipeline, type ViewState } from '../canvas/pipeline.ts';
import { chartTheme, currentThemeMode, watchThemeMode } from '../canvas/theme.ts';
import { today } from '../filters/model.ts';
import { Icon } from '../shell/Icon.tsx';
import { emitZoneMarkEvent } from './events.ts';
import type { SharedQuery } from './queryCache.ts';
import { dashboardHook } from './testHook.ts';
import { useActionHighlight, useSelectionSync, zoneMarks } from './zoneActions.ts';

interface SheetZoneProps {
    dashboardId: Id;
    zoneId: Id;
    sheet: Sheet;
    dataSource: DataSource;
    parameters: Parameter[];
    showTitle: boolean;
    shared: SharedQuery;
}

function zoneMessage(state: ViewState): string | undefined {
    if (state.phase === 'empty') return 'This sheet is empty';
    if (state.phase === 'invalid' && !state.view) return 'This sheet can’t be drawn yet';
    if (state.phase === 'failed' && !state.view) return 'The query failed';
    return undefined;
}

export function SheetZone({
    dashboardId,
    zoneId,
    sheet,
    dataSource,
    parameters,
    showTitle,
    shared,
}: SheetZoneProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<Chart | null>(null);
    const pipelineRef = useRef<ViewPipeline | null>(null);
    const [state, setState] = useState<ViewState>({ phase: 'empty', diagnostics: [], revision: 0 });
    const [size, setSize] = useState<Size | null>(null);
    // Read by the chart callbacks, which outlive a render
    const ids = useRef({ dashboardId, zoneId, sheetId: sheet.id });
    useEffect(() => {
        ids.current = { dashboardId, zoneId, sheetId: sheet.id };
    });

    // One pipeline per zone; queries go through the dashboard's shared cache
    useEffect(() => {
        const pipeline = createViewPipeline({
            query: (sql, signal) => shared.query(sql, signal),
            onChange: setState,
        });
        pipelineRef.current = pipeline;
        return () => {
            pipeline.dispose();
            pipelineRef.current = null;
        };
    }, [shared]);

    // Parameters too, so a change parameter action re-queries the sheets that read it
    useEffect(() => {
        pipelineRef.current?.update(sheet, dataSource, parameters, today());
    }, [sheet, dataSource, parameters, shared]);

    // The picked marks as field values, for the dashboard actions
    const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
    const described = (keys: MarkKey[]) =>
        zoneMarks(pipelineRef.current?.state.view, chartRef.current, keys);

    // The chart: made once, follows the theme, reports its marks, measures its box
    useEffect(() => {
        const host = hostRef.current!;
        const chart = createChart(host, {
            theme: chartTheme(currentThemeMode()),
            onSelectionChange: (keys) =>
                emitZoneMarkEvent({
                    kind: 'select',
                    ...ids.current,
                    keys,
                    ...described(keys),
                    point: pointer.current,
                }),
            onHover: (mark) => {
                const keys = mark ? [mark.key] : [];
                emitZoneMarkEvent({ kind: 'hover', ...ids.current, keys, ...described(keys) });
            },
        });
        const onPointerDown = (event: PointerEvent) => {
            pointer.current = { x: event.clientX, y: event.clientY };
        };
        host.addEventListener('pointerdown', onPointerDown);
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
            host.removeEventListener('pointerdown', onPointerDown);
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
        chart.render(view.input.layout, view.input.rows, view.input.encoding, size);
    }, [view, size]);

    const highlighted = useActionHighlight(sheet.id, chartRef, view, size);
    useSelectionSync(sheet.id, chartRef, view);

    useEffect(() => {
        const hook = dashboardHook();
        if (!hook) return;
        hook.zones.set(zoneId, {
            sheetId: sheet.id,
            state: () =>
                pipelineRef.current?.state ?? { phase: 'empty', diagnostics: [], revision: 0 },
            scene: () => chartRef.current?.scene ?? null,
            selection: () => chartRef.current?.selection ?? [],
            highlight: () => highlighted.current,
        });
        return () => {
            hook.zones.delete(zoneId);
        };
    }, [zoneId, sheet.id, highlighted]);

    const drawn = view !== undefined && state.phase !== 'empty';
    const message = zoneMessage(state);

    return (
        <div className="dm-zone-sheet">
            {showTitle ? <h3 className="dm-zone-title">{sheet.name}</h3> : null}
            <div
                className="dm-view dm-zone-view"
                data-phase={state.phase}
                aria-busy={state.phase === 'loading'}
                data-testid="zone-view"
            >
                <div className="dm-view-progress" aria-hidden="true" />
                <div
                    ref={hostRef}
                    className="dm-view-chart"
                    data-drawn={drawn}
                    role="group"
                    aria-label={`${sheet.name} chart`}
                />
                {message ? <p className="dm-zone-message">{message}</p> : null}
            </div>
        </div>
    );
}

// Legends and filter cards come with the Marks card and filter work; until then the tile
// holds their place in the layout and says what will be there
function Placeholder({
    icon,
    title,
    detail,
}: {
    icon: 'color' | 'filter';
    title: string;
    detail: string;
}) {
    return (
        <div className="dm-zone-placeholder">
            <Icon name={icon} size={14} />
            <div>
                <p className="dm-zone-placeholder-title">{title}</p>
                <p>{detail}</p>
            </div>
        </div>
    );
}

interface ZoneContentProps {
    dashboardId: Id;
    zoneId: Id;
    item: DashboardItem;
    workbook: Workbook;
    shared: SharedQuery;
}

export function ZoneContent({ dashboardId, zoneId, item, workbook, shared }: ZoneContentProps) {
    switch (item.kind) {
        case 'sheet': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            const dataSource =
                sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
            if (!sheet || !dataSource) return <p className="dm-zone-message">Missing sheet</p>;
            return (
                <SheetZone
                    dashboardId={dashboardId}
                    zoneId={zoneId}
                    sheet={sheet}
                    dataSource={dataSource}
                    parameters={workbook.parameters}
                    showTitle={item.showTitle}
                    shared={shared}
                />
            );
        }
        case 'text':
            return <p className="dm-zone-text">{item.text || 'Text'}</p>;
        case 'blank':
            return <div className="dm-zone-blank" aria-label="Blank" />;
        case 'legend': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            return (
                <Placeholder
                    icon="color"
                    title={`${item.encoding[0].toUpperCase()}${item.encoding.slice(1)} legend`}
                    detail={sheet?.name ?? 'Missing sheet'}
                />
            );
        }
        case 'filterCard': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            const filter = sheet?.filters.find((f) => f.id === item.filterId);
            return (
                <Placeholder
                    icon="filter"
                    title="Filter"
                    detail={filter ? `${sheet!.name} · ${filter.field}` : 'Missing filter'}
                />
            );
        }
        default:
            return <p className="dm-zone-message">{item.kind}</p>;
    }
}
