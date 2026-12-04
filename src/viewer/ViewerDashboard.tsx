// A dashboard in the viewer: tiles where src/dashboard's layout engine puts them, and
// nothing to drag, resize or select. Every tile kind draws without trusting the workbook:
// text is text, links and images only take http(s), and web pages aren't embedded.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { solveLayout, type Size } from '../dashboard/index.ts';
import type { Dashboard, DashboardItem, Id, Workbook } from '../spec/index.ts';
import { useEditor, useEditorStore } from '../ui/context.ts';
import { onZoneMarkEvent } from '../ui/dashboard/events.ts';
import { zoneLabel } from '../ui/dashboard/labels.ts';
import { dashboardHook } from '../ui/dashboard/testHook.ts';
import { Legend } from '../ui/marks/index.ts';
import { Icon } from '../ui/shell/Icon.tsx';
import { createViewerActions } from './actions.ts';
import { FilterCard, ParameterControl } from './controls.tsx';
import { safeUrl } from './model.ts';
import { ViewerChart, type Drawing } from './ViewerChart.tsx';

// Space around the canvas, the same as the dashboard editor's
const STAGE_PADDING = 24;

function ParameterZone({ item }: { item: Extract<DashboardItem, { kind: 'parameterControl' }> }) {
    const parameter = useEditor((s) =>
        s.workbook.parameters.find((p) => p.id === item.parameterId),
    );
    if (!parameter) return <p className="dm-zone-message">Missing parameter</p>;
    return <ParameterControl parameter={parameter} />;
}

function ZoneBody({
    dashboardId,
    zoneId,
    item,
    workbook,
    onNavigate,
    drawings,
    onDrawn,
}: {
    dashboardId: Id;
    zoneId: Id;
    item: DashboardItem;
    workbook: Workbook;
    onNavigate(id: Id): void;
    // What each sheet zone drew, by zone, for the legend tiles
    drawings: Map<Id, { sheetId: Id; drawing: Drawing }>;
    onDrawn(zoneId: Id, sheetId: Id, drawing: Drawing | null): void;
}) {
    switch (item.kind) {
        case 'sheet': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            const dataSource =
                sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
            if (!sheet || !dataSource) return <p className="dm-zone-message">Missing sheet</p>;
            return (
                <ViewerChart
                    sheet={sheet}
                    dataSource={dataSource}
                    zoneId={zoneId}
                    dashboardId={dashboardId}
                    title={item.showTitle}
                    onDrawn={(drawing) => onDrawn(zoneId, sheet.id, drawing)}
                />
            );
        }
        case 'filterCard': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            const filter = sheet?.filters.find((f) => f.id === item.filterId);
            const dataSource =
                sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
            if (!sheet || !filter || !dataSource) {
                return <p className="dm-zone-message">Missing filter</p>;
            }
            return (
                <FilterCard
                    sheet={sheet}
                    dataSource={dataSource}
                    filter={filter}
                    className="dm-viewer-zone-control"
                />
            );
        }
        case 'parameterControl':
            return <ParameterZone item={item} />;
        case 'text':
            // Always a text node: whatever the workbook says, it never becomes markup
            return <p className="dm-zone-text">{item.text}</p>;
        case 'image': {
            const src = safeUrl(item.src, true);
            const link = safeUrl(item.link);
            if (!src) return <p className="dm-zone-message">Image not shown</p>;
            const image = (
                <img
                    className="dm-viewer-image"
                    data-fit={item.fit}
                    src={src}
                    alt=""
                    referrerPolicy="no-referrer"
                />
            );
            return link ? (
                <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dm-viewer-image-link"
                >
                    {image}
                </a>
            ) : (
                image
            );
        }
        case 'webPage': {
            // Not embedded: a page from a shared file shouldn't run inside this one
            const url = safeUrl(item.url);
            return (
                <div className="dm-zone-placeholder">
                    <Icon name="table" size={14} />
                    <div>
                        <p className="dm-zone-placeholder-title">Web page</p>
                        {url ? (
                            <a href={url} target="_blank" rel="noopener noreferrer">
                                {new URL(url).host}
                            </a>
                        ) : (
                            <p>No link</p>
                        )}
                    </div>
                </div>
            );
        }
        case 'navigation': {
            const exists = workbook.order.includes(item.target);
            return (
                <div className="dm-viewer-nav">
                    <button
                        type="button"
                        className="dm-btn"
                        disabled={!exists}
                        onClick={() => onNavigate(item.target)}
                    >
                        {item.label}
                    </button>
                </div>
            );
        }
        case 'legend': {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            // The legends of the first zone that shows this sheet
            const drawn = [...drawings.values()].find((d) => d.sheetId === item.sheetId);
            if (drawn && drawn.drawing.scene.legends.length > 0) {
                return (
                    <div className="dm-viewer-zone-legend">
                        <Legend
                            scene={drawn.drawing.scene}
                            rows={drawn.drawing.input.rows}
                            encoding={drawn.drawing.input.encoding}
                            onHighlight={drawn.drawing.highlight}
                        />
                    </div>
                );
            }
            return (
                <div className="dm-zone-placeholder">
                    <Icon name="color" size={14} />
                    <div>
                        <p className="dm-zone-placeholder-title">
                            {`${item.encoding[0].toUpperCase()}${item.encoding.slice(1)} legend`}
                        </p>
                        <p>{sheet?.name ?? 'Missing sheet'}</p>
                    </div>
                </div>
            );
        }
        case 'blank':
            return <div className="dm-zone-blank" />;
    }
}

export function ViewerDashboard({
    dashboard,
    workbook,
    onNavigate,
}: {
    dashboard: Dashboard;
    workbook: Workbook;
    onNavigate(id: Id): void;
}) {
    const store = useEditorStore();
    const stageRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });

    useLayoutEffect(() => {
        const stage = stageRef.current!;
        const measure = () =>
            setViewport((old) => {
                const width = Math.max(0, stage.clientWidth - STAGE_PADDING * 2);
                const height = Math.max(0, stage.clientHeight - STAGE_PADDING * 2);
                return old.width === width && old.height === height ? old : { width, height };
            });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(stage);
        return () => observer.disconnect();
    }, []);

    const layout = useMemo(() => solveLayout(dashboard, viewport), [dashboard, viewport]);

    const [drawings, setDrawings] = useState<Map<Id, { sheetId: Id; drawing: Drawing }>>(
        () => new Map(),
    );
    const onDrawn = useCallback((zoneId: Id, sheetId: Id, drawing: Drawing | null) => {
        setDrawings((old) => {
            const next = new Map(old);
            if (drawing) next.set(zoneId, { sheetId, drawing });
            else next.delete(zoneId);
            return next;
        });
    }, []);

    // Marks clicked in this dashboard's zones go to the actions (#28 plugs in there)
    const navigate = useRef(onNavigate);
    useEffect(() => {
        navigate.current = onNavigate;
    });
    // One action runner per dashboard on screen; #28 plugs in through actions.ts
    const drawingsRef = useRef(drawings);
    useEffect(() => {
        drawingsRef.current = drawings;
    });
    useEffect(() => {
        const actions = createViewerActions({
            dashboard,
            getWorkbook: () => store.getState().workbook,
            apply: (command) => store.getState().dispatch(command),
            highlight: (sheetId, keys) => {
                for (const zone of drawingsRef.current.values()) {
                    if (zone.sheetId === sheetId) zone.drawing.highlight(keys);
                }
            },
            navigate: (id) => navigate.current(id),
        });
        return onZoneMarkEvent((event) => actions.run(event));
    }, [dashboard, store]);

    // e2e tests read the solved layout through the dashboard hook
    const latest = useRef(layout);
    useEffect(() => {
        latest.current = layout;
    });
    useEffect(() => {
        const hook = dashboardHook();
        if (!hook) return;
        hook.layout = () => latest.current;
        return () => {
            hook.layout = () => null;
        };
    }, []);

    return (
        <main className="dm-viewer-work" aria-label={dashboard.name}>
            <div ref={stageRef} className="dm-dash-stage">
                <div
                    className="dm-dash-canvas"
                    data-testid="viewer-dashboard"
                    style={{ width: layout.canvas.width, height: layout.canvas.height }}
                >
                    {layout.zones.map((zone) => (
                        <div
                            key={zone.nodeId}
                            className="dm-zone"
                            role="group"
                            aria-label={zoneLabel(zone.item, workbook)}
                            data-testid={`zone-${zone.nodeId}`}
                            data-kind={zone.item.kind}
                            data-floating={zone.floating}
                            style={{
                                left: zone.rect.x,
                                top: zone.rect.y,
                                width: zone.rect.width,
                                height: zone.rect.height,
                                zIndex: zone.floating ? 10 + zone.z : 1,
                            }}
                        >
                            <div className="dm-zone-card">
                                <ZoneBody
                                    dashboardId={dashboard.id}
                                    zoneId={zone.nodeId}
                                    item={zone.item}
                                    workbook={workbook}
                                    onNavigate={onNavigate}
                                    drawings={drawings}
                                    onDrawn={onDrawn}
                                />
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </main>
    );
}
