// A pill on a shelf or the Marks card: drag it to move, drag it off to remove,
// click (or Enter) for its menu, Delete to remove.
import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import type { DataSource, Pill } from '../../spec/index.ts';
import { removePillCommand } from '../commands.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { DrillToggle } from '../data-pane/DrillToggle.tsx';
import { useDragSource } from '../dnd/hooks.ts';
import { pillText, pillTitle } from '../labels.ts';
import { TableCalcDialog } from '../table-calc/TableCalcDialog.tsx';
import { PillChip } from './PillChip.tsx';
import { PillMenu } from './PillMenu.tsx';

interface ShelfPillProps {
    pill: Pill;
    sheetId: string;
    dataSource: DataSource;
    // Who the pill sits on, for its accessible name: "SUM(Sales) on Columns"
    place: string;
}

export function ShelfPill({ pill, sheetId, dataSource, place }: ShelfPillProps) {
    const store = useEditorStore();
    const text = pillText(pill, dataSource);
    const title = pillTitle(text);
    const { setNode, handlers, attributes, dragging } = useDragSource(
        { kind: 'pill', pillId: pill.id },
        title,
    );
    const nodeRef = useRef<HTMLDivElement | null>(null);
    const [menu, setMenu] = useState<{ instant: boolean; anchor: HTMLElement }>();
    const [editingTableCalc, setEditingTableCalc] = useState(false);
    const sheet = useEditor((s) => s.workbook.sheets.find((item) => item.id === sheetId));

    const setRef = useCallback(
        (node: HTMLDivElement | null) => {
            nodeRef.current = node;
            setNode(node);
        },
        [setNode],
    );

    const closeMenu = useCallback((restoreFocus: boolean) => {
        setMenu(undefined);
        if (restoreFocus) nodeRef.current?.focus();
    }, []);

    // The menu closes first and gives focus to the pill, so the dialog hands focus back
    // to the pill when it closes
    const editTableCalc = useCallback(() => {
        setMenu(undefined);
        nodeRef.current?.focus();
        setEditingTableCalc(true);
    }, []);

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Enter') {
            event.preventDefault();
            setMenu({ instant: true, anchor: event.currentTarget });
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            store.getState().dispatch(removePillCommand(sheetId, pill.id, title));
            return;
        }
        handlers?.onKeyDown?.(event);
    }

    return (
        <>
            <PillChip
                ref={setRef}
                text={text}
                lead={<DrillToggle sheetId={sheetId} pillId={pill.id} title={title} />}
                {...attributes}
                {...handlers}
                onKeyDown={onKeyDown}
                onClick={(event) => {
                    setMenu({ instant: false, anchor: event.currentTarget });
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ instant: false, anchor: event.currentTarget });
                }}
                aria-label={`${title} on ${place}`}
                aria-haspopup="menu"
                aria-expanded={menu ? true : undefined}
                className={dragging ? 'is-dragging' : undefined}
                data-slot-item=""
                data-settle-id={`pill:${pill.id}`}
                data-pill-id={pill.id}
                data-testid="pill"
            />
            {menu && sheet ? (
                <PillMenu
                    anchor={menu.anchor}
                    sheet={sheet}
                    pill={pill}
                    title={title}
                    dataSource={dataSource}
                    instant={menu.instant}
                    onClose={closeMenu}
                    onEditTableCalc={editTableCalc}
                />
            ) : null}
            {editingTableCalc && sheet ? (
                <TableCalcDialog
                    sheet={sheet}
                    pill={pill}
                    title={title}
                    dataSource={dataSource}
                    onClose={() => setEditingTableCalc(false)}
                />
            ) : null}
        </>
    );
}
