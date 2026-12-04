// The Analytics tab of the left pane: items to drag onto the view, and what the sheet
// already shows, each with Edit and Remove.
//
// Dragging is our own pointer handling, not dnd-kit's: the drop zones are drawn by this
// folder over the view, so the shelves' drop rules (src/ui/dnd) never see an analytics
// item. Enter or Space on an item starts a keyboard drag: focus moves to the drop zones.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AnalyticsItem, Sheet } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { itemLabel, palette, scopeLabels, type PaletteItem } from './catalog.ts';
import { clearTotalsCommand, removeItemCommand } from './commands.ts';
import { cancelDrag, endDrag } from './drop.ts';
import { Glyph, PaletteGlyph } from './glyphs.tsx';
import { useAnalyticsUi } from './uiState.ts';
import './analytics.css';

// Movement before a press becomes a drag, so a click stays a click
const DRAG_SLOP = 4;

function targetUnder(x: number, y: number): string | undefined {
    const element = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>('[data-analytics-target]');
    if (!element || element.getAttribute('aria-disabled') === 'true') return undefined;
    return element.dataset.analyticsTarget;
}

function PaletteRow({ item }: { item: PaletteItem }) {
    const store = useEditorStore();
    const dragging = useAnalyticsUi((s) => s.drag?.item.key === item.key);
    const cleanup = useRef<(() => void) | null>(null);

    useEffect(() => () => cleanup.current?.(), []);

    function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
        if (event.button !== 0) return;
        const start = { x: event.clientX, y: event.clientY };
        let started = false;

        const move = (e: PointerEvent) => {
            if (!started) {
                if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_SLOP) return;
                started = true;
                document.documentElement.classList.add('dm-dragging');
            }
            const over = targetUnder(e.clientX, e.clientY);
            useAnalyticsUi.setState({
                drag: { item, mode: 'pointer', x: e.clientX, y: e.clientY, over },
            });
        };
        const up = () => {
            stop();
            if (started) endDrag(store);
        };
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            stop();
            if (started) cancelDrag();
        };
        const stop = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            window.removeEventListener('keydown', key, true);
            cleanup.current = null;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        window.addEventListener('keydown', key, true);
        cleanup.current = stop;
    }

    return (
        <div
            role="button"
            tabIndex={0}
            className={dragging ? 'dm-field dm-an-item is-dragging' : 'dm-field dm-an-item'}
            aria-roledescription="draggable"
            aria-label={`${item.label}. Press Enter to pick where it goes.`}
            data-testid={`analytics-${item.key}`}
            onPointerDown={onPointerDown}
            onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                useAnalyticsUi.setState({ drag: { item, mode: 'keyboard', x: 0, y: 0 } });
            }}
        >
            <PaletteGlyph itemKey={item.key} />
            <span className="dm-field-name">{item.label}</span>
        </div>
    );
}

// The label that follows the pointer
function Ghost() {
    const drag = useAnalyticsUi((s) => (s.drag?.mode === 'pointer' ? s.drag : undefined));
    if (!drag) return null;
    return createPortal(
        <div
            className={drag.over ? 'dm-an-ghost is-over' : 'dm-an-ghost'}
            style={{ transform: `translate3d(${drag.x + 12}px, ${drag.y + 10}px, 0)` }}
            data-analytics-ghost=""
            aria-hidden="true"
        >
            <PaletteGlyph itemKey={drag.item.key} size={14} />
            {drag.item.label}
        </div>,
        document.body,
    );
}

function itemDetail(item: AnalyticsItem, captions: Record<string, string>): string {
    if (item.kind === 'forecast') {
        const model =
            item.model.mode === 'auto'
                ? 'Automatic'
                : item.model.mode === 'autoNoSeason'
                  ? 'Automatic, no season'
                  : 'Custom';
        const interval = item.predictionInterval
            ? `${Math.round(item.predictionInterval * 100)}% interval`
            : 'No interval';
        return `${model} · ${interval}`;
    }
    if (item.kind === 'cluster') {
        const k = item.clusters === 'auto' ? 'Automatic' : `${item.clusters} clusters`;
        const n = item.variables.length;
        return `${k} · ${n} ${n === 1 ? 'variable' : 'variables'}`;
    }
    if (!('axisPillId' in item)) return item.kind === 'trendLine' ? 'Every pane' : '';
    const axis = captions[item.axisPillId] ?? 'Axis';
    return `${axis} · ${scopeLabels[item.scope]}`;
}

function totalsSummary(sheet: Sheet): string | null {
    const parts: string[] = [];
    if (sheet.totals.columnGrandTotals) parts.push('Column grand totals');
    if (sheet.totals.rowGrandTotals) parts.push('Row grand totals');
    if ([...sheet.rows, ...sheet.columns].some((pill) => pill.subtotals)) parts.push('Subtotals');
    return parts.length > 0 ? parts.join(', ') : null;
}

function ViewItems({ sheet, captions }: { sheet: Sheet; captions: Record<string, string> }) {
    const store = useEditorStore();
    const totals = totalsSummary(sheet);
    const shown = sheet.analytics;
    if (shown.length === 0 && !totals) {
        return <p className="dm-an-empty">Drag an item onto the view to add it.</p>;
    }
    const row = (
        key: string,
        label: string,
        detail: string,
        onEdit: () => void,
        onRemove: () => void,
    ) => (
        <li
            key={key}
            className="dm-an-row"
            data-testid={`analytics-item-${key}`}
            onContextMenu={(event) => {
                event.preventDefault();
                useAnalyticsUi.setState({
                    menu: { itemId: key, x: event.clientX, y: event.clientY },
                });
            }}
        >
            <span className="dm-an-row-text">
                <span className="dm-an-row-label">{label}</span>
                {detail ? <span className="dm-an-row-detail">{detail}</span> : null}
            </span>
            <button
                type="button"
                className="dm-btn is-icon"
                aria-label={`Edit ${label}`}
                onClick={onEdit}
            >
                <Glyph name="edit" size={14} />
            </button>
            <button
                type="button"
                className="dm-btn is-icon"
                aria-label={`Remove ${label}`}
                onClick={onRemove}
            >
                <Icon name="close" size={12} />
            </button>
        </li>
    );
    return (
        <ul className="dm-an-list" aria-label="Analytics in this view">
            {shown.map((item) => {
                const label = itemLabel(item);
                return row(
                    item.id,
                    label,
                    itemDetail(item, captions),
                    () => useAnalyticsUi.setState({ editing: item.id }),
                    () => store.getState().dispatch(removeItemCommand(sheet.id, item.id, label)),
                );
            })}
            {totals
                ? row(
                      'totals',
                      'Totals',
                      totals,
                      () => useAnalyticsUi.setState({ editing: 'totals' }),
                      () => store.getState().dispatch(clearTotalsCommand(sheet)),
                  )
                : null}
        </ul>
    );
}

export function AnalyticsPane({
    sheet,
    captions,
}: {
    sheet: Sheet | undefined;
    // Display captions of the pills on Rows and Columns, like "SUM(Sales)"
    captions: Record<string, string>;
}) {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const groups = ['Summarize', 'Model', 'Custom'] as const;

    if (!sheet) {
        return <p className="dm-an-empty">Open a sheet to add analytics.</p>;
    }

    return (
        <div className="dm-an" data-testid="analytics-pane">
            {groups.map((group) => {
                const id = `analytics-${group.toLowerCase()}`;
                const expanded = open[group] ?? true;
                return (
                    <div role="group" aria-labelledby={id} key={group}>
                        <button
                            type="button"
                            id={id}
                            className="dm-group-title dm-caps"
                            aria-expanded={expanded}
                            onClick={() => setOpen({ ...open, [group]: !expanded })}
                        >
                            <Icon name="chev" />
                            {group}
                        </button>
                        {expanded
                            ? palette
                                  .filter((item) => item.group === group)
                                  .map((item) => <PaletteRow key={item.key} item={item} />)
                            : null}
                    </div>
                );
            })}
            <div role="group" aria-labelledby="analytics-in-view">
                <h3 id="analytics-in-view" className="dm-group-title dm-caps dm-an-heading">
                    In this view
                </h3>
                <ViewItems sheet={sheet} captions={captions} />
            </div>
            <Ghost />
        </div>
    );
}
