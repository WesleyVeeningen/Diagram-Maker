// The "…" button and right-click menu of a field in the data pane: create bins, a group or a
// set from it, edit the bins, group or set it is, combine sets, leave a hierarchy.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { canBin, canGroup, canMakeSet, hierarchyOf } from '../../calc/params/index.ts';
import type { DataSource, Field } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { removeFromHierarchyCommand } from './commands.ts';
import { openDialog } from './dialogState.ts';
import { Menu, type MenuSection } from './Menu.tsx';

export function fieldMenu(field: Field, dataSource: DataSource, leaveHierarchy: () => void) {
    const create: MenuSection = { label: 'Create', items: [] };
    if (canBin(field)) {
        create.items.push({
            key: 'bins',
            label: 'Bins…',
            onSelect: () => openDialog({ kind: 'bin', of: field.id }),
        });
    }
    if (canGroup(field)) {
        create.items.push({
            key: 'group',
            label: 'Group…',
            onSelect: () => openDialog({ kind: 'group', of: field.id }),
        });
    }
    if (canMakeSet(field)) {
        create.items.push({
            key: 'set',
            label: 'Set…',
            onSelect: () => openDialog({ kind: 'set', of: field.id }),
        });
    }

    const edit: MenuSection = { items: [] };
    if (field.source === 'bin' || field.source === 'group' || field.source === 'set') {
        const what = { bin: 'bins', group: 'group', set: 'set' }[field.source];
        edit.items.push({
            key: 'edit',
            label: `Edit ${what}…`,
            onSelect: () =>
                openDialog({ kind: field.source as 'bin', of: field.of, field: field.id }),
        });
    }
    if (field.source === 'set') {
        const others = dataSource.fields.filter(
            (f) => f.source === 'set' && f.of === field.of && f.id !== field.id,
        );
        edit.items.push({
            key: 'combine',
            label: 'Create combined set…',
            disabled: others.length === 0,
            onSelect: () => openDialog({ kind: 'set', of: field.of, combineWith: field.id }),
        });
    }
    if (hierarchyOf(dataSource, field.id)) {
        edit.items.push({
            key: 'leave',
            label: 'Remove from hierarchy',
            onSelect: leaveHierarchy,
        });
    }
    return [create, edit].filter((section) => section.items.length > 0);
}

// Spread `onContextMenu` on the field row and render `button` and `menu` inside it
export function useFieldActions(field: Field, dataSource: DataSource) {
    const store = useEditorStore();
    const [menu, setMenu] = useState<{ anchor: HTMLElement; instant: boolean }>();
    const sections = fieldMenu(field, dataSource, () =>
        store.getState().dispatch(removeFromHierarchyCommand(dataSource.id, field)),
    );
    const anchorRef = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (menu) anchorRef.current = menu.anchor;
    }, [menu]);
    const close = useCallback((restoreFocus: boolean) => {
        setMenu(undefined);
        if (restoreFocus) anchorRef.current?.focus();
    }, []);

    const onContextMenu = (event: MouseEvent<HTMLElement>) => {
        if (sections.length === 0) return;
        event.preventDefault();
        setMenu({ anchor: event.currentTarget, instant: false });
    };

    const button =
        sections.length > 0 ? (
            <button
                type="button"
                className="dm-field-more"
                aria-label={`${field.name} actions`}
                aria-haspopup="menu"
                aria-expanded={menu ? true : undefined}
                data-testid={`field-actions-${field.id}`}
                // The row is draggable: a press here opens the menu instead
                onPointerDown={(event) => event.stopPropagation()}
                // Enter and Space would start a keyboard drag of the row or pill
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                }}
                onClick={(event) =>
                    setMenu({ anchor: event.currentTarget, instant: event.detail === 0 })
                }
            >
                <Icon name="more" size={14} />
            </button>
        ) : null;

    const popup = menu ? (
        <Menu
            anchor={menu.anchor}
            label={`${field.name} actions`}
            sections={sections}
            instant={menu.instant}
            onClose={close}
        />
    ) : null;

    return { onContextMenu, button, popup };
}
