// The pane next to a dashboard: sheets and objects to drag onto it, whether new tiles are
// tiled or floating, the dashboard size, and the settings of the selected tile.
import { useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
    addFloating,
    addTiled,
    bringToFront,
    defaultFloatingSize,
    describeSize,
    locateNode,
    moveToFloating,
    moveToTiled,
    newNodeId,
    presetOf,
    removeNode,
    sendToBack,
    setDashboardSize,
    setFloatingRect,
    sizePresets,
    updateItem,
    type DropSubject,
    type SolvedLayout,
    type TiledDropTarget,
} from '../../dashboard/index.ts';
import {
    dashboardSheets,
    toggleUseAsFilter,
    filterFromSheetAction,
} from '../../dashboard/actions/index.ts';
import type { Dashboard, DashboardItem, DashboardSize, Id, Workbook } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { Icon, type IconName } from '../shell/Icon.tsx';
import { dashboardCommand } from './commands.ts';
import { ActionsSection } from './ActionsSection.tsx';
import { pressToDrag } from './dragState.ts';
import { zoneLabel } from './labels.ts';

// Where a tile goes when it is added without a drag: after everything on the dashboard
function endTarget(dashboard: Dashboard): TiledDropTarget {
    const root = dashboard.root;
    if (root.type === 'container' && root.children.length === 0)
        return { nodeId: root.id, edge: 'fill' };
    const along = root.type === 'container' && root.direction === 'horizontal';
    return { nodeId: root.id, edge: along ? 'right' : 'bottom' };
}

interface PaneEntryProps {
    icon: IconName;
    label: string;
    item?: DashboardItem;
    testId: string;
    disabledReason?: string;
    onAdd(item: DashboardItem): void;
}

// A sheet or object: drag it onto the canvas, or press Enter / double-click to add it
function PaneEntry({ icon, label, item, testId, disabledReason, onAdd }: PaneEntryProps) {
    const disabled = !item;
    const subject: DropSubject | undefined = item ? { kind: 'new', item } : undefined;
    return (
        <li
            className="dm-dash-entry"
            tabIndex={disabled ? -1 : 0}
            aria-disabled={disabled}
            title={disabled ? disabledReason : `Drag onto the dashboard, or press Enter to add`}
            data-testid={testId}
            onPointerDown={(event: ReactPointerEvent<HTMLLIElement>) => {
                if (subject) pressToDrag(event, subject, label);
            }}
            onDoubleClick={() => item && onAdd(item)}
            onKeyDown={(event: KeyboardEvent<HTMLLIElement>) => {
                if (event.key === 'Enter' && item) onAdd(item);
            }}
        >
            <Icon name={icon} size={14} />
            <span className="dm-field-name">{label}</span>
        </li>
    );
}

// A whole-pixel number field that commits on Enter or when it loses focus
function PixelInput({
    label,
    value,
    onCommit,
}: {
    label: string;
    value: number;
    onCommit(value: number): void;
}) {
    const [text, setText] = useState(String(value));
    const [shownValue, setShownValue] = useState(value);
    // Follow outside changes (undo, a drag) unless it is being typed in
    if (shownValue !== value) {
        setShownValue(value);
        setText(String(value));
    }
    function commit() {
        const number = Math.round(Number(text));
        if (Number.isFinite(number) && number !== value) onCommit(number);
        else setText(String(value));
    }
    return (
        <label className="dm-dash-number">
            <span>{label}</span>
            <input
                type="number"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') commit();
                }}
            />
        </label>
    );
}

function SizeSection({
    dashboard,
    onChange,
}: {
    dashboard: Dashboard;
    onChange(size: DashboardSize): void;
}) {
    const size = dashboard.size;
    const preset = presetOf(size);
    return (
        <section className="dm-dash-section" aria-labelledby="dash-size">
            <h2 id="dash-size" className="dm-caps">
                Size
            </h2>
            <div className="dm-segmented" role="radiogroup" aria-label="Size mode">
                {(['fixed', 'automatic', 'range'] as const).map((mode) => (
                    <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={size.mode === mode}
                        onClick={() => {
                            if (mode === size.mode) return;
                            if (mode === 'automatic') onChange({ mode });
                            else if (mode === 'fixed') onChange({ mode, width: 1280, height: 800 });
                            else
                                onChange({
                                    mode,
                                    minWidth: 800,
                                    minHeight: 600,
                                    maxWidth: 1600,
                                    maxHeight: 1000,
                                });
                        }}
                    >
                        {mode[0].toUpperCase() + mode.slice(1)}
                    </button>
                ))}
            </div>
            {size.mode === 'fixed' ? (
                <>
                    <select
                        className="dm-dash-select"
                        aria-label="Preset"
                        value={preset?.id ?? 'custom'}
                        onChange={(event) => {
                            const next = sizePresets.find((p) => p.id === event.target.value);
                            if (next)
                                onChange({ mode: 'fixed', width: next.width, height: next.height });
                        }}
                    >
                        {sizePresets.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.width} × {p.height})
                            </option>
                        ))}
                        {preset ? null : <option value="custom">Custom</option>}
                    </select>
                    <div className="dm-dash-numbers">
                        <PixelInput
                            label="W"
                            value={size.width}
                            onCommit={(width) => onChange({ ...size, width: Math.max(1, width) })}
                        />
                        <PixelInput
                            label="H"
                            value={size.height}
                            onCommit={(height) =>
                                onChange({ ...size, height: Math.max(1, height) })
                            }
                        />
                    </div>
                </>
            ) : null}
            {size.mode === 'range' ? (
                <div className="dm-dash-numbers is-grid">
                    <PixelInput
                        label="Min W"
                        value={size.minWidth}
                        onCommit={(v) => onChange({ ...size, minWidth: Math.max(0, v) })}
                    />
                    <PixelInput
                        label="Max W"
                        value={size.maxWidth}
                        onCommit={(v) => onChange({ ...size, maxWidth: Math.max(0, v) })}
                    />
                    <PixelInput
                        label="Min H"
                        value={size.minHeight}
                        onCommit={(v) => onChange({ ...size, minHeight: Math.max(0, v) })}
                    />
                    <PixelInput
                        label="Max H"
                        value={size.maxHeight}
                        onCommit={(v) => onChange({ ...size, maxHeight: Math.max(0, v) })}
                    />
                </div>
            ) : null}
            {size.mode === 'automatic' && dashboard.floating.length > 0 ? (
                <p className="dm-dash-note" role="note">
                    Floating tiles keep their pixel position, so they can land elsewhere on other
                    screens.
                </p>
            ) : (
                <p className="dm-dash-note">{describeSize(size)}</p>
            )}
        </section>
    );
}

interface DashboardPaneProps {
    dashboard: Dashboard;
    workbook: Workbook;
    layout: SolvedLayout | null;
    selectedId?: Id;
    onSelect(id: Id | undefined): void;
    floatingByDefault: boolean;
    onFloatingByDefault(floating: boolean): void;
}

export function DashboardPane({
    dashboard,
    workbook,
    layout,
    selectedId,
    onSelect,
    floatingByDefault,
    onFloatingByDefault,
}: DashboardPaneProps) {
    const store = useEditorStore();
    const commit = (label: string, update: (d: Dashboard) => Dashboard, mergeKey?: string) =>
        store.getState().dispatch(dashboardCommand(dashboard.id, label, update, mergeKey));

    // Enter or double-click: tiled after everything else, or floating in the top left
    function add(item: DashboardItem, label: string) {
        const id = newNodeId(dashboard);
        if (floatingByDefault) {
            const size = defaultFloatingSize(item);
            commit(`Add ${label}, floating`, (d) => addFloatingAt(d, item, size));
        } else {
            commit(`Add ${label}`, (d) => addTiled(d, item, endTarget(d)));
        }
        onSelect(id);
    }

    // Legends and filter cards belong to a sheet: the first one on this dashboard
    const sheetsOnDashboard = (layout?.zones ?? []).flatMap((z) =>
        z.item.kind === 'sheet' ? [z.item.sheetId] : [],
    );
    const legendSheet = sheetsOnDashboard[0] ?? workbook.sheets[0]?.id;
    const filterSheet = [...sheetsOnDashboard, ...workbook.sheets.map((s) => s.id)]
        .map((id) => workbook.sheets.find((s) => s.id === id))
        .find((sheet) => sheet && sheet.filters.length > 0);

    const objects: { icon: IconName; label: string; item?: DashboardItem; reason?: string }[] = [
        { icon: 'text', label: 'Text', item: { kind: 'text', text: dashboard.name } },
        { icon: 'table', label: 'Blank', item: { kind: 'blank' } },
        {
            icon: 'color',
            label: 'Legend',
            item: legendSheet
                ? { kind: 'legend', sheetId: legendSheet, encoding: 'color' }
                : undefined,
            reason: 'Add a sheet first',
        },
        {
            icon: 'filter',
            label: 'Filter',
            item: filterSheet
                ? {
                      kind: 'filterCard',
                      sheetId: filterSheet.id,
                      filterId: filterSheet.filters[0].id,
                      display: 'multiList',
                      values: 'all',
                      showApply: false,
                  }
                : undefined,
            reason: 'Add a filter to a sheet first',
        },
    ];

    const selected = selectedId ? locateNode(dashboard, selectedId) : undefined;
    const selectedZone = layout?.zones.find((z) => z.nodeId === selectedId);

    return (
        <aside className="dm-data dm-dash-pane" aria-label="Dashboard" data-testid="dashboard-pane">
            <section className="dm-dash-section" aria-labelledby="dash-sheets">
                <h2 id="dash-sheets" className="dm-caps">
                    Sheets <span className="dm-count">{workbook.sheets.length}</span>
                </h2>
                <ul className="dm-dash-list">
                    {workbook.sheets.map((sheet) => (
                        <PaneEntry
                            key={sheet.id}
                            icon="sheet"
                            label={sheet.name}
                            testId={`dash-sheet-${sheet.id}`}
                            item={{
                                kind: 'sheet',
                                sheetId: sheet.id,
                                fit: 'entire',
                                showTitle: true,
                            }}
                            onAdd={(item) => add(item, sheet.name)}
                        />
                    ))}
                </ul>
            </section>

            <section className="dm-dash-section" aria-labelledby="dash-objects">
                <h2 id="dash-objects" className="dm-caps">
                    Objects
                </h2>
                <ul className="dm-dash-list">
                    {objects.map((object) => (
                        <PaneEntry
                            key={object.label}
                            icon={object.icon}
                            label={object.label}
                            item={object.item}
                            testId={`dash-object-${object.label.toLowerCase()}`}
                            disabledReason={object.reason}
                            onAdd={(item) => add(item, object.label)}
                        />
                    ))}
                </ul>
                <div className="dm-segmented" role="radiogroup" aria-label="New tiles">
                    {[false, true].map((floating) => (
                        <button
                            key={String(floating)}
                            type="button"
                            role="radio"
                            aria-checked={floatingByDefault === floating}
                            onClick={() => onFloatingByDefault(floating)}
                        >
                            {floating ? 'Floating' : 'Tiled'}
                        </button>
                    ))}
                </div>
                <p className="dm-dash-note">Hold Shift while dropping for the other one.</p>
            </section>

            <ActionsSection dashboard={dashboard} workbook={workbook} />

            <SizeSection
                dashboard={dashboard}
                onChange={(size) =>
                    commit('Change dashboard size', (d) => setDashboardSize(d, size))
                }
            />

            {selected && selected.node.type === 'item' && selectedZone ? (
                <section
                    className="dm-dash-section"
                    aria-labelledby="dash-tile"
                    data-testid="tile-settings"
                >
                    <h2 id="dash-tile" className="dm-caps">
                        {zoneLabel(selected.node.item, workbook)}
                    </h2>
                    <TileSettings
                        workbook={workbook}
                        dashboard={dashboard}
                        id={selected.node.id}
                        item={selected.node.item}
                        floating={selectedZone.floating}
                        rect={selectedZone.rect}
                        commit={commit}
                        onRemoved={() => onSelect(undefined)}
                    />
                </section>
            ) : null}
        </aside>
    );
}

// Cascade new floating tiles a little, so they don't hide each other
function addFloatingAt(
    dashboard: Dashboard,
    item: DashboardItem,
    size: { width: number; height: number },
) {
    const offset = 24 + (dashboard.floating.length % 8) * 16;
    return addFloating(dashboard, item, { x: offset, y: offset, ...size });
}

interface TileSettingsProps {
    workbook: Workbook;
    dashboard: Dashboard;
    id: Id;
    item: DashboardItem;
    floating: boolean;
    rect: { x: number; y: number; width: number; height: number };
    commit(label: string, update: (d: Dashboard) => Dashboard, mergeKey?: string): void;
    onRemoved(): void;
}

function TileSettings({
    workbook,
    dashboard,
    id,
    item,
    floating,
    rect,
    commit,
    onRemoved,
}: TileSettingsProps) {
    const [text, setText] = useState(item.kind === 'text' ? item.text : '');
    const [shownText, setShownText] = useState(text);
    if (item.kind === 'text' && item.text !== shownText) {
        setShownText(item.text);
        setText(item.text);
    }

    return (
        <>
            <div className="dm-segmented" role="radiogroup" aria-label="Layout">
                {[false, true].map((value) => (
                    <button
                        key={String(value)}
                        type="button"
                        role="radio"
                        aria-checked={floating === value}
                        onClick={() => {
                            if (value === floating) return;
                            if (value) {
                                const size = {
                                    width: Math.min(rect.width, 480),
                                    height: Math.min(rect.height, 360),
                                };
                                commit('Float tile', (d) =>
                                    moveToFloating(d, id, {
                                        x: rect.x + 16,
                                        y: rect.y + 16,
                                        ...size,
                                    }),
                                );
                            } else {
                                commit('Tile it', (d) => moveToTiled(d, id, endTarget(d)));
                            }
                        }}
                    >
                        {value ? 'Floating' : 'Tiled'}
                    </button>
                ))}
            </div>

            {floating ? (
                <>
                    <div className="dm-dash-numbers is-grid">
                        <PixelInput
                            label="X"
                            value={rect.x}
                            onCommit={(x) =>
                                commit('Move tile', (d) => setFloatingRect(d, id, { ...rect, x }))
                            }
                        />
                        <PixelInput
                            label="Y"
                            value={rect.y}
                            onCommit={(y) =>
                                commit('Move tile', (d) => setFloatingRect(d, id, { ...rect, y }))
                            }
                        />
                        <PixelInput
                            label="W"
                            value={rect.width}
                            onCommit={(width) =>
                                commit('Resize tile', (d) =>
                                    setFloatingRect(d, id, { ...rect, width }),
                                )
                            }
                        />
                        <PixelInput
                            label="H"
                            value={rect.height}
                            onCommit={(height) =>
                                commit('Resize tile', (d) =>
                                    setFloatingRect(d, id, { ...rect, height }),
                                )
                            }
                        />
                    </div>
                    <div className="dm-dash-row">
                        <button
                            type="button"
                            className="dm-btn"
                            onClick={() => commit('Bring to front', (d) => bringToFront(d, id))}
                        >
                            Bring to front
                        </button>
                        <button
                            type="button"
                            className="dm-btn"
                            onClick={() => commit('Send to back', (d) => sendToBack(d, id))}
                        >
                            Send to back
                        </button>
                    </div>
                </>
            ) : (
                <p className="dm-dash-note">
                    {rect.width} × {rect.height}. Drag the seams between tiles to resize.
                </p>
            )}

            {item.kind === 'sheet' ? (
                <label className="dm-dash-check">
                    <input
                        type="checkbox"
                        checked={item.showTitle}
                        onChange={(event) => {
                            const showTitle = event.target.checked;
                            commit(showTitle ? 'Show title' : 'Hide title', (d) =>
                                updateItem(d, id, (it) =>
                                    it.kind === 'sheet' ? { ...it, showTitle } : it,
                                ),
                            );
                        }}
                    />
                    Show title
                </label>
            ) : null}

            {item.kind === 'sheet' ? (
                <UseAsFilter workbook={workbook} dashboard={dashboard} sheetId={item.sheetId} />
            ) : null}

            {item.kind === 'text' ? (
                <textarea
                    className="dm-dash-textarea"
                    aria-label="Text"
                    value={text}
                    rows={3}
                    onChange={(event) => {
                        setText(event.target.value);
                        const value = event.target.value;
                        // Typing is one undo step per pause
                        commit(
                            'Edit text',
                            (d) =>
                                updateItem(d, id, (it) =>
                                    it.kind === 'text' ? { ...it, text: value } : it,
                                ),
                            `text:${dashboard.id}:${id}`,
                        );
                    }}
                />
            ) : null}

            <button
                type="button"
                className="dm-btn"
                data-testid="remove-tile"
                onClick={() => {
                    commit('Remove tile', (d) => removeNode(d, id));
                    onRemoved();
                }}
            >
                <Icon name="close" size={14} />
                Remove from dashboard
            </button>
        </>
    );
}

// "Use as filter": clicking a mark in this sheet filters every other sheet on the dashboard
function UseAsFilter({
    workbook,
    dashboard,
    sheetId,
}: {
    workbook: Workbook;
    dashboard: Dashboard;
    sheetId: Id;
}) {
    const store = useEditorStore();
    const on = !!filterFromSheetAction(dashboard, sheetId);
    const name = workbook.sheets.find((s) => s.id === sheetId)?.name ?? sheetId;
    const others = dashboardSheets(dashboard).length > 1;
    return (
        <label
            className="dm-dash-check"
            title={others || on ? undefined : 'Add another sheet to filter first'}
        >
            <input
                type="checkbox"
                data-testid="use-as-filter"
                checked={on}
                disabled={!on && !others}
                onChange={() =>
                    store.getState().dispatch({
                        label: on ? `Stop using ${name} as filter` : `Use ${name} as filter`,
                        apply: (wb) => toggleUseAsFilter(wb, dashboard.id, sheetId, name),
                        select: () => dashboard.id,
                    })
                }
            />
            Use as filter
        </label>
    );
}
