// Everything the Analytics pane puts over the view: the drop zones while an item is
// dragged, the menu of an item (right-click on a line or in the pane), and its dialog.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import type { RenderInput } from '../../render/index.ts';
import type { DataSource, Sheet } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { dropContext, itemLabel, targetsFor, type DropTarget } from './catalog.ts';
import { clearTotalsCommand, removeItemCommand } from './commands.ts';
import { cancelDrag, endDrag } from './drop.ts';
import { ItemDialog, TotalsDialog } from './ItemDialog.tsx';
import { ItemMenu } from './ItemMenu.tsx';
import { targetKey, useAnalyticsUi } from './uiState.ts';
import './analytics.css';

function DropZones({ sheet, input }: { sheet: Sheet; input: RenderInput | undefined }) {
    const store = useEditorStore();
    const drag = useAnalyticsUi((s) => s.drag);
    const cardRef = useRef<HTMLDivElement>(null);
    const item = drag?.item;

    const context = useMemo(() => dropContext(sheet, input), [sheet, input]);
    const targets = useMemo(() => (item ? targetsFor(item, context) : []), [item, context]);

    // The pane ends the drag, so it needs to know what these zones offer
    useLayoutEffect(() => {
        if (!item) return;
        useAnalyticsUi.setState({ zones: { context, targets } });
        return () => useAnalyticsUi.setState({ zones: undefined });
    }, [item, context, targets]);

    // A keyboard drag starts on the first target that takes the item
    const keyboard = drag?.mode === 'keyboard';
    useEffect(() => {
        if (!keyboard) return;
        cardRef.current
            ?.querySelector<HTMLElement>('[data-analytics-target]:not([aria-disabled="true"])')
            ?.focus();
    }, [keyboard]);

    if (!drag || !item) return null;

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelDrag();
        }
    }

    function drop(target: DropTarget, disabled: string | undefined) {
        if (!disabled) endDrag(store, target);
    }

    // Axis targets come in rows, one per measure axis; the rest are one row
    const rows = new Map<string, typeof targets>();
    for (const t of targets) {
        const group = t.group ?? '';
        rows.set(group, [...(rows.get(group) ?? []), t]);
    }
    const empty =
        targets.length === 0
            ? item.targets === 'axis'
                ? 'Put a measure on Rows or Columns to draw this against its axis.'
                : 'Nothing in this view takes it.'
            : undefined;

    return (
        <div className="dm-an-zones" data-mode={drag.mode} data-testid="analytics-drop-zones">
            <div
                ref={cardRef}
                className="dm-an-card"
                role="dialog"
                aria-label={`Add ${item.label}`}
                onKeyDown={onKeyDown}
            >
                <p className="dm-an-card-title">
                    Add {item.label}
                    {drag.mode === 'keyboard' ? (
                        <span className="dm-an-card-hint">Esc to cancel</span>
                    ) : null}
                </p>
                {empty ? <p className="dm-an-card-empty">{empty}</p> : null}
                <div className={item.targets === 'axis' ? 'dm-an-grid' : 'dm-an-stack'}>
                    {[...rows].map(([group, list]) => (
                        <Fragment key={group}>
                            {group ? <span className="dm-an-axis">{group}</span> : null}
                            {list.map(({ target, label, disabled }) => {
                                const key = targetKey(target);
                                const over = drag.over === key;
                                return (
                                    <button
                                        key={key}
                                        type="button"
                                        className="dm-an-target"
                                        data-analytics-target={key}
                                        data-over={over || undefined}
                                        aria-disabled={disabled ? true : undefined}
                                        title={disabled}
                                        data-testid={`analytics-target-${key}`}
                                        onClick={() => drop(target, disabled)}
                                    >
                                        {label}
                                    </button>
                                );
                            })}
                        </Fragment>
                    ))}
                </div>
            </div>
        </div>
    );
}

export function AnalyticsLayer({
    sheet,
    dataSource,
    input,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    input: RenderInput | undefined;
}) {
    const store = useEditorStore();
    const editing = useAnalyticsUi((s) => s.editing);
    const menu = useAnalyticsUi((s) => s.menu);

    // A different sheet closes whatever was open for the last one
    useEffect(() => {
        useAnalyticsUi.setState({ editing: undefined, menu: undefined });
    }, [sheet.id]);

    const editItem =
        editing && editing !== 'totals'
            ? sheet.analytics.find((item) => item.id === editing)
            : undefined;
    const menuItem =
        menu && menu.itemId !== 'totals'
            ? sheet.analytics.find((item) => item.id === menu.itemId)
            : undefined;
    const close = () => useAnalyticsUi.setState({ editing: undefined });

    return (
        <>
            <DropZones sheet={sheet} input={input} />
            {menu && (menuItem || menu.itemId === 'totals') ? (
                <ItemMenu
                    x={menu.x}
                    y={menu.y}
                    label={menuItem ? itemLabel(menuItem) : 'Totals'}
                    onClose={() => useAnalyticsUi.setState({ menu: undefined })}
                    onEdit={() =>
                        useAnalyticsUi.setState({ menu: undefined, editing: menu.itemId })
                    }
                    onRemove={() => {
                        useAnalyticsUi.setState({ menu: undefined });
                        store
                            .getState()
                            .dispatch(
                                menuItem
                                    ? removeItemCommand(sheet.id, menuItem.id, itemLabel(menuItem))
                                    : clearTotalsCommand(sheet),
                            );
                    }}
                />
            ) : null}
            {editItem ? (
                <ItemDialog
                    key={editItem.id}
                    sheet={sheet}
                    dataSource={dataSource}
                    item={editItem}
                    input={input}
                    onClose={close}
                />
            ) : null}
            {editing === 'totals' ? (
                <TotalsDialog sheet={sheet} dataSource={dataSource} onClose={close} />
            ) : null}
        </>
    );
}
