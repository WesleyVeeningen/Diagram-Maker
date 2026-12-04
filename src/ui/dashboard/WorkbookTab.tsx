// One tab of the tab bar, for a sheet or a dashboard: click to switch, double-click or F2
// to rename, right-click (or the context menu key) for Rename and Delete.
import {
    useEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode,
} from 'react';
import type { Id, Workbook } from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import type { Command } from '../store/editorStore.ts';
import {
    addDashboardCommand,
    canRemoveTab,
    removeTabCommand,
    renameTabCommand,
} from './commands.ts';

interface TabMenuProps {
    at: { x: number; y: number };
    canRemove: boolean;
    onRename(): void;
    onRemove(): void;
    onClose(): void;
}

function TabMenu({ at, canRemove, onRename, onRemove, onClose }: TabMenuProps) {
    const ref = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    useEffect(() => {
        close.current = onClose;
    });

    // Focus the first item; a press anywhere else closes the menu
    useEffect(() => {
        ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        function onPointer(event: PointerEvent) {
            if (!ref.current?.contains(event.target as Node)) close.current();
        }
        window.addEventListener('pointerdown', onPointer, true);
        return () => window.removeEventListener('pointerdown', onPointer, true);
    }, []);

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const items = [
            ...ref.current!.querySelectorAll<HTMLElement>(
                '[role="menuitem"]:not([aria-disabled="true"])',
            ),
        ];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'Escape') onClose();
        else if (event.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
        else if (event.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus();
        else if (event.key === 'Enter' || event.key === ' ')
            (document.activeElement as HTMLElement).click();
        else return;
        event.preventDefault();
    }

    // The menu opens above the tab bar, growing up from the pointer
    return (
        <div
            ref={ref}
            className="dm-menu is-animated dm-tab-menu"
            role="menu"
            aria-label="Tab"
            style={{ left: at.x, bottom: window.innerHeight - at.y }}
            onKeyDown={onKeyDown}
        >
            <div role="menuitem" tabIndex={-1} className="dm-menu-item" onClick={onRename}>
                <span className="dm-menu-check" />
                Rename
                <kbd className="dm-menu-kbd">F2</kbd>
            </div>
            <div
                role="menuitem"
                tabIndex={-1}
                className="dm-menu-item is-danger"
                aria-disabled={!canRemove}
                title={canRemove ? undefined : 'A workbook keeps at least one sheet'}
                data-testid="tab-delete"
                onClick={() => canRemove && onRemove()}
            >
                <span className="dm-menu-check">
                    <Icon name="close" size={12} />
                </span>
                Delete
            </div>
        </div>
    );
}

interface WorkbookTabProps {
    id: Id;
    name: string;
    kind: 'sheet' | 'dashboard' | 'story';
    active: boolean;
    // Tabs other than sheets and dashboards (stories, src/stories) bring their own icon and
    // their own rename and delete
    icon?: ReactNode;
    commands?: {
        rename(name: string): Command;
        remove(workbook: Workbook): Command;
        canRemove: boolean;
    };
}

export function WorkbookTab({ id, name, kind, active, icon, commands }: WorkbookTabProps) {
    const store = useEditorStore();
    const canRemoveSpec = useEditor((s) => canRemoveTab(s.workbook, id));
    const canRemove = commands ? commands.canRemove : canRemoveSpec;
    const [editing, setEditing] = useState(false);
    const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();

    function rename(value: string) {
        setEditing(false);
        const next = value.trim();
        if (next && next !== name)
            store
                .getState()
                .dispatch(commands ? commands.rename(next) : renameTabCommand(id, next));
        document.getElementById(`tab-${id}`)?.focus();
    }

    function openMenu(event: MouseEvent<HTMLButtonElement>) {
        event.preventDefault();
        store.getState().setActive(id);
        setMenuAt({ x: event.clientX, y: event.clientY });
    }

    function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (event.key === 'F2') {
            event.preventDefault();
            setEditing(true);
        } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            setMenuAt({ x: box.left, y: box.top });
        }
    }

    if (editing) {
        return (
            <input
                className="dm-tab dm-tab-rename"
                aria-label={`Rename ${name}`}
                defaultValue={name}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => rename(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') rename(event.currentTarget.value);
                    if (event.key === 'Escape') {
                        setEditing(false);
                        document.getElementById(`tab-${id}`)?.focus();
                    }
                }}
                data-testid="tab-rename"
            />
        );
    }

    return (
        <>
            <button
                id={`tab-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="dm-tab"
                data-kind={kind}
                onClick={() => store.getState().setActive(id)}
                onDoubleClick={() => setEditing(true)}
                onContextMenu={openMenu}
                onKeyDown={onKeyDown}
            >
                {icon ?? <Icon name={kind === 'dashboard' ? 'dashboard' : 'sheet'} size={14} />}
                {name}
            </button>
            {menuAt ? (
                <TabMenu
                    at={menuAt}
                    canRemove={canRemove}
                    onClose={() => setMenuAt(undefined)}
                    onRename={() => {
                        setMenuAt(undefined);
                        setEditing(true);
                    }}
                    onRemove={() => {
                        setMenuAt(undefined);
                        const state = store.getState();
                        state.dispatch(
                            commands
                                ? commands.remove(state.workbook)
                                : removeTabCommand(state.workbook, id),
                        );
                    }}
                />
            ) : null}
        </>
    );
}

export function NewDashboardButton() {
    const store = useEditorStore();
    return (
        <button
            type="button"
            className="dm-btn is-icon"
            aria-label="New dashboard"
            title="New dashboard"
            data-testid="new-dashboard"
            onClick={() => store.getState().dispatch(addDashboardCommand())}
        >
            <Icon name="dashboard" />
        </button>
    );
}
