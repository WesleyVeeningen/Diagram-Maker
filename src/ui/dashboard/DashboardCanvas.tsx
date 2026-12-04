// The dashboard canvas: tiles where the layout engine puts them, split handles between
// tiled neighbours, resize handles on the selected floating tile, and the drop indicator
// while something is dragged over it.
//
// Direct manipulation: resizing and moving show a draft layout under the pointer, frame by
// frame, and commit one undoable command on release. Escape puts everything back.
import {
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type PointerEvent as ReactPointerEvent,
} from 'react';
import {
    addFloating,
    addTiled,
    bringToFront,
    defaultFloatingSize,
    floatingRectAt,
    moveToFloating,
    moveToTiled,
    newNodeId,
    previewTiledDrop,
    removeNode,
    resizeSplit,
    setFloatingRect,
    solveLayout,
    tiledTargetAt,
    type DropSubject,
    type Point,
    type Rect,
    type Size,
    type SolvedLayout,
    type TiledDropTarget,
} from '../../dashboard/index.ts';
import type { Dashboard, DashboardItem, Id, Workbook } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { dashboardCommand } from './commands.ts';
import { pressToDrag, setDropHandler, trackPointer, useDashboardDrag } from './dragState.ts';
import type { SharedQuery } from './queryCache.ts';
import { dashboardHook } from './testHook.ts';
import { zoneLabel } from './labels.ts';
import { ZoneContent } from './ZoneContent.tsx';

// Space around the canvas inside the work area
const STAGE_PADDING = 24;
// Smallest floating tile a resize allows
const MIN_FLOATING = 24;

type HandleDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const handleDirs: HandleDir[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

// A floating rectangle after dragging handle `dir` by `delta`
function resizedRect(rect: Rect, dir: HandleDir, delta: Point): Rect {
    let { x, y, width, height } = rect;
    if (dir.includes('e')) width = Math.max(MIN_FLOATING, width + delta.x);
    if (dir.includes('s')) height = Math.max(MIN_FLOATING, height + delta.y);
    if (dir.includes('w')) {
        const right = x + width;
        width = Math.max(MIN_FLOATING, width - delta.x);
        x = right - width;
    }
    if (dir.includes('n')) {
        const bottom = y + height;
        height = Math.max(MIN_FLOATING, height - delta.y);
        y = bottom - height;
    }
    return { x, y, width, height };
}

// What a drop over the canvas would do right now
type DropPlan =
    { kind: 'tiled'; target: TiledDropTarget; rect: Rect } | { kind: 'floating'; rect: Rect };

interface DashboardCanvasProps {
    dashboard: Dashboard;
    workbook: Workbook;
    shared: SharedQuery;
    selectedId?: Id;
    onSelect(id: Id | undefined): void;
    // New tiles float by default (the pane's Tiled / Floating switch)
    floatingByDefault: boolean;
    // The solved layout on screen, drafts included, for the pane
    onLayout(layout: SolvedLayout): void;
}

export function DashboardCanvas({
    dashboard,
    workbook,
    shared,
    selectedId,
    onSelect,
    floatingByDefault,
    onLayout,
}: DashboardCanvasProps) {
    const store = useEditorStore();
    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
    // A layout edit in progress (resize or floating move), not committed yet
    const [draft, setDraft] = useState<Dashboard>();
    // The tiled drop shown while a floating tile is moved with Shift held
    const [movePlan, setMovePlan] = useState<DropPlan>();
    const dragging = useDashboardDrag((s) => s.drag !== undefined);

    // The work area minus the padding is the viewport an automatic dashboard fills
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

    const shown = draft ?? dashboard;
    const layout = useMemo(() => solveLayout(shown, viewport), [shown, viewport]);

    useEffect(() => onLayout(layout), [layout, onLayout]);

    // Read by pointer callbacks that outlive a render
    const latest = useRef({ dashboard, layout, floatingByDefault });
    useEffect(() => {
        latest.current = { dashboard, layout, floatingByDefault };
    });

    useEffect(() => {
        const hook = dashboardHook();
        if (!hook) return;
        hook.layout = () => latest.current.layout;
        return () => {
            hook.layout = () => null;
        };
    }, []);

    function toCanvas(client: Point): Point {
        const box = canvasRef.current!.getBoundingClientRect();
        return { x: client.x - box.left, y: client.y - box.top };
    }

    // ---------- dropping a dragged sheet, object or tile ----------

    function planFor(subject: DropSubject, client: Point, shift: boolean): DropPlan | undefined {
        const { dashboard, layout, floatingByDefault } = latest.current;
        const p = toCanvas(client);
        const inside =
            p.x >= 0 && p.y >= 0 && p.x < layout.canvas.width && p.y < layout.canvas.height;
        if (!inside) return undefined;

        const moving = subject.kind === 'move' ? subject.nodeId : undefined;
        const movingZone = moving ? layout.zones.find((z) => z.nodeId === moving) : undefined;
        // New tiles follow the pane's switch, a moved tile keeps its kind; Shift flips both
        const floatingMode = (movingZone ? movingZone.floating : floatingByDefault) !== shift;

        if (floatingMode) {
            const size = movingZone
                ? { width: movingZone.rect.width, height: movingZone.rect.height }
                : defaultFloatingSize(subject.kind === 'new' ? subject.item : { kind: 'blank' });
            return { kind: 'floating', rect: floatingRectAt(p, size, layout.canvas) };
        }

        const target = tiledTargetAt(dashboard, layout, p, moving);
        if (!target) return undefined;
        const rect = cachedPreview(dashboard, subject, target, layout.canvas);
        return rect ? { kind: 'tiled', target, rect } : undefined;
    }

    // The indicator follows the drag store; a plan is worked out per pointer move
    const [dragPlan, setDragPlan] = useState<DropPlan>();
    useEffect(
        () =>
            useDashboardDrag.subscribe(({ drag }) =>
                setDragPlan(drag ? planFor(drag.subject, drag.client, drag.shift) : undefined),
            ),
        // planFor only reads refs
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );
    const plan = dragPlan ?? movePlan;

    function commit(label: string, update: (d: Dashboard) => Dashboard) {
        store.getState().dispatch(dashboardCommand(dashboard.id, label, update));
    }

    // The drop itself: the same plan the indicator showed
    useEffect(() => {
        setDropHandler((drop) => {
            const planned = planFor(drop.subject, drop.client, drop.shift);
            if (!planned) return;
            const { dashboard } = latest.current;
            const subject = drop.subject;
            if (subject.kind === 'new') {
                const id = newNodeId(dashboard);
                if (planned.kind === 'tiled') {
                    commit(`Add ${drop.label}`, (d) => addTiled(d, subject.item, planned.target));
                } else {
                    commit(`Add ${drop.label}, floating`, (d) =>
                        addFloating(d, subject.item, planned.rect),
                    );
                }
                onSelect(id);
                return;
            }
            if (planned.kind === 'tiled') {
                commit(`Move ${drop.label}`, (d) => moveToTiled(d, subject.nodeId, planned.target));
            } else {
                commit(`Float ${drop.label}`, (d) =>
                    moveToFloating(d, subject.nodeId, planned.rect),
                );
            }
            onSelect(subject.nodeId);
        });
        return () => setDropHandler(undefined);
    });

    // ---------- moving and resizing in place ----------

    function startSplit(
        event: ReactPointerEvent<HTMLElement>,
        containerId: Id,
        index: number,
        horizontal: boolean,
    ) {
        const base = dashboard;
        const startLayout = layout;
        const apply = (delta: Point) => (d: Dashboard) =>
            resizeSplit(d, startLayout, containerId, index, horizontal ? delta.x : delta.y);
        trackPointer(
            event,
            (delta) => setDraft(apply(delta)(base)),
            (delta) => {
                setDraft(undefined);
                if (delta) commit('Resize tiles', apply(delta));
            },
        );
    }

    function startFloatingResize(
        event: ReactPointerEvent<HTMLElement>,
        id: Id,
        rect: Rect,
        dir: HandleDir,
    ) {
        const base = dashboard;
        const rectFor = (delta: Point) => resizedRect(rect, dir, delta);
        trackPointer(
            event,
            (delta) => setDraft(setFloatingRect(base, id, rectFor(delta))),
            (delta) => {
                setDraft(undefined);
                if (delta)
                    commit(`Resize ${labelOf(id)}`, (d) => setFloatingRect(d, id, rectFor(delta)));
            },
        );
    }

    // A floating tile follows the pointer 1:1. With Shift held it is put back in the tiles.
    function startFloatingMove(event: ReactPointerEvent<HTMLElement>, id: Id, rect: Rect) {
        const base = dashboard;
        const start = { x: event.clientX, y: event.clientY };
        const moved = (delta: Point) => ({ ...rect, x: rect.x + delta.x, y: rect.y + delta.y });
        const tiledPlan = (delta: Point) =>
            planFor(
                { kind: 'move', nodeId: id },
                { x: start.x + delta.x, y: start.y + delta.y },
                true,
            );
        trackPointer(
            event,
            (delta, shift) => {
                setDraft(setFloatingRect(base, id, moved(delta)));
                setMovePlan(shift ? tiledPlan(delta) : undefined);
            },
            (delta, shift) => {
                setDraft(undefined);
                setMovePlan(undefined);
                if (!delta) return;
                const planned = shift ? tiledPlan(delta) : undefined;
                if (planned?.kind === 'tiled') {
                    commit(`Move ${labelOf(id)}`, (d) => moveToTiled(d, id, planned.target));
                } else if (delta.x !== 0 || delta.y !== 0) {
                    commit(`Move ${labelOf(id)}`, (d) =>
                        bringToFront(setFloatingRect(d, id, moved(delta)), id),
                    );
                }
            },
        );
    }

    function labelOf(id: Id): string {
        const zone = layout.zones.find((z) => z.nodeId === id);
        return zone ? zoneLabel(zone.item, workbook) : 'tile';
    }

    function onGripDown(
        event: ReactPointerEvent<HTMLElement>,
        id: Id,
        floating: boolean,
        rect: Rect,
        item: DashboardItem,
    ) {
        event.stopPropagation();
        onSelect(id);
        if (floating) startFloatingMove(event, id, rect);
        else pressToDrag(event, { kind: 'move', nodeId: id }, zoneLabel(item, workbook));
    }

    // Delete removes the tile; arrows nudge a floating one (Shift: 10 px)
    function onZoneKey(event: KeyboardEvent<HTMLElement>, id: Id, floating: boolean, rect: Rect) {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            commit(`Remove ${labelOf(id)}`, (d) => removeNode(d, id));
            onSelect(undefined);
            return;
        }
        if (event.key === 'Escape') {
            onSelect(undefined);
            return;
        }
        const step = event.shiftKey ? 10 : 1;
        const moves: Record<string, Point> = {
            ArrowLeft: { x: -step, y: 0 },
            ArrowRight: { x: step, y: 0 },
            ArrowUp: { x: 0, y: -step },
            ArrowDown: { x: 0, y: step },
        };
        const move = moves[event.key];
        if (!floating || !move) return;
        event.preventDefault();
        const next = { ...rect, x: rect.x + move.x, y: rect.y + move.y };
        store
            .getState()
            .dispatch(
                dashboardCommand(
                    dashboard.id,
                    `Move ${labelOf(id)}`,
                    (d) => setFloatingRect(d, id, next),
                    `nudge:${id}`,
                ),
            );
    }

    const selectedZone = layout.zones.find((z) => z.nodeId === selectedId);
    const dropTarget = plan?.kind === 'tiled' ? plan.target : undefined;

    return (
        <div
            ref={stageRef}
            className="dm-dash-stage"
            onPointerDown={(event) => {
                if (event.target === event.currentTarget) onSelect(undefined);
            }}
        >
            <div
                ref={canvasRef}
                className="dm-dash-canvas"
                style={{ width: layout.canvas.width, height: layout.canvas.height }}
                data-testid="dashboard-canvas"
                data-dragging={dragging ? 'true' : undefined}
                onPointerDown={(event) => {
                    if (event.target === event.currentTarget) onSelect(undefined);
                }}
            >
                {isEmpty(dashboard) && !dragging ? (
                    <div className="dm-dash-empty">
                        <p className="dm-dash-empty-title">Drag sheets here</p>
                        <p>Drop a sheet from the left to start. Hold Shift to float it.</p>
                    </div>
                ) : null}

                {layout.zones.map((zone) => {
                    const { rect } = zone;
                    return (
                        <div
                            key={zone.nodeId}
                            className="dm-zone"
                            role="group"
                            aria-label={zoneLabel(zone.item, workbook)}
                            tabIndex={0}
                            data-testid={`zone-${zone.nodeId}`}
                            data-kind={zone.item.kind}
                            data-floating={zone.floating}
                            data-selected={zone.nodeId === selectedId}
                            data-drop-target={
                                zone.nodeId === dropTarget?.nodeId ? dropTarget.edge : undefined
                            }
                            style={{
                                left: rect.x,
                                top: rect.y,
                                width: rect.width,
                                height: rect.height,
                                zIndex: zone.floating ? 10 + zone.z : 1,
                            }}
                            onPointerDown={() => onSelect(zone.nodeId)}
                            onKeyDown={(event) =>
                                onZoneKey(event, zone.nodeId, zone.floating, rect)
                            }
                        >
                            <div className="dm-zone-card">
                                <ZoneContent
                                    dashboardId={dashboard.id}
                                    zoneId={zone.nodeId}
                                    item={zone.item}
                                    workbook={workbook}
                                    shared={shared}
                                />
                            </div>
                            <div
                                className="dm-zone-grip"
                                title={
                                    zone.floating
                                        ? 'Drag to move. Hold Shift to tile it.'
                                        : 'Drag to move. Hold Shift to float it.'
                                }
                                aria-hidden="true"
                                data-testid={`zone-grip-${zone.nodeId}`}
                                onPointerDown={(event) =>
                                    onGripDown(event, zone.nodeId, zone.floating, rect, zone.item)
                                }
                            />
                        </div>
                    );
                })}

                {layout.containers.flatMap(splitters).map((split) => (
                    <div
                        key={`${split.containerId}-${split.index}`}
                        className="dm-split"
                        data-direction={split.horizontal ? 'horizontal' : 'vertical'}
                        data-testid={`split-${split.containerId}-${split.index}`}
                        style={{ ...box(split.rect), zIndex: split.floating ? 10 + split.z : 5 }}
                        onPointerDown={(event) =>
                            startSplit(event, split.containerId, split.index, split.horizontal)
                        }
                    />
                ))}

                {selectedZone?.floating ? (
                    <div
                        className="dm-float-frame"
                        style={{ ...box(selectedZone.rect), zIndex: 100 }}
                        aria-hidden="true"
                    >
                        {handleDirs.map((dir) => (
                            <div
                                key={dir}
                                className="dm-float-handle"
                                data-dir={dir}
                                data-testid={`handle-${dir}`}
                                onPointerDown={(event) =>
                                    startFloatingResize(
                                        event,
                                        selectedZone.nodeId,
                                        selectedZone.rect,
                                        dir,
                                    )
                                }
                            />
                        ))}
                    </div>
                ) : null}

                {plan ? <DropIndicator plan={plan} canvas={layout.canvas} /> : null}
            </div>
        </div>
    );
}

function isEmpty(dashboard: Dashboard): boolean {
    const root = dashboard.root;
    return (
        root.type === 'container' && root.children.length === 0 && dashboard.floating.length === 0
    );
}

// The gap between a tile's rectangle and its card (--space-2)
const TILE_INSET = 4;

const insetRect = (rect: Rect, by: number): Rect => ({
    x: rect.x + by,
    y: rect.y + by,
    width: Math.max(0, rect.width - by * 2),
    height: Math.max(0, rect.height - by * 2),
});

const box = (rect: Rect) => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });

// Hit areas on the seams between neighbours in a container
const SPLIT_WIDTH = 8;

function splitters(container: SolvedLayout['containers'][number]) {
    const horizontal = container.direction === 'horizontal';
    const { rect } = container;
    let along = horizontal ? rect.x : rect.y;
    return container.children.slice(0, -1).map((child, index) => {
        along += child.length;
        const seam: Rect = horizontal
            ? { x: along - SPLIT_WIDTH / 2, y: rect.y, width: SPLIT_WIDTH, height: rect.height }
            : { x: rect.x, y: along - SPLIT_WIDTH / 2, width: rect.width, height: SPLIT_WIDTH };
        return {
            containerId: container.nodeId,
            index,
            horizontal,
            floating: container.floating,
            z: container.z,
            rect: seam,
        };
    });
}

// Where the dragged tile will land. One element for the whole canvas, cut down to the
// target with clip-path, so moving between targets glides instead of jumping. It mounts
// when a target appears, so its first frame is already in place and only fades in.
function DropIndicator({ plan, canvas }: { plan: DropPlan; canvas: Size }) {
    // Inset like the tile cards, so the wash lines up with where the card will be
    const rect = insetRect(plan.rect, TILE_INSET);
    const right = canvas.width - rect.x - rect.width;
    const bottom = canvas.height - rect.y - rect.height;
    return (
        <div
            className="dm-drop-indicator"
            aria-hidden="true"
            data-kind={plan.kind}
            data-testid="drop-indicator"
            style={{
                clipPath: `inset(${rect.y}px ${right}px ${bottom}px ${rect.x}px round var(--radius-panel))`,
            }}
        />
    );
}

// Previews are solved on a copy of the dashboard. Kept per dashboard object, so a changed
// dashboard never shows an old preview.
const previews = new WeakMap<Dashboard, Map<string, Rect | undefined>>();

function cachedPreview(
    dashboard: Dashboard,
    subject: DropSubject,
    target: TiledDropTarget,
    canvas: Size,
): Rect | undefined {
    let cache = previews.get(dashboard);
    if (!cache) previews.set(dashboard, (cache = new Map()));
    const who = subject.kind === 'move' ? subject.nodeId : `new:${subject.item.kind}`;
    const key = `${who}:${target.nodeId}:${target.edge}:${canvas.width}x${canvas.height}`;
    if (!cache.has(key)) cache.set(key, previewTiledDrop(dashboard, subject, target, canvas));
    return cache.get(key);
}
