// The menu on a pill: Discrete / Continuous, Dimension / Measure, aggregation and Remove.
// Opens under the pill. Arrow keys move, Enter or Space picks, Escape closes.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
    canBeContinuous,
    resolvePill,
    type Aggregation,
    type DataSource,
    type Pill,
} from '../../spec/index.ts';
import { aggregationCommand, kindCommand, removePillCommand, roleCommand } from '../commands.ts';
import { useEditorStore } from '../context.ts';
import { aggregationLabels } from '../labels.ts';
import type { Command } from '../store/editorStore.ts';
import { Icon } from './Icon.tsx';

const numberAggregations: Aggregation[] = [
    'sum',
    'avg',
    'median',
    'count',
    'countd',
    'min',
    'max',
    'stdev',
    'var',
];
const otherAggregations: Aggregation[] = ['count', 'countd', 'min', 'max', 'attr'];

interface MenuItem {
    key: string;
    label: string;
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    command: Command;
}

interface MenuGroup {
    label?: string;
    items: MenuItem[];
}

function menuGroups(
    sheetId: string,
    pill: Pill,
    title: string,
    dataSource: DataSource,
): MenuGroup[] {
    const resolved = resolvePill(pill, dataSource);
    if (!resolved?.field) {
        return [
            {
                items: [
                    {
                        key: 'remove',
                        label: 'Remove',
                        danger: true,
                        command: removePillCommand(sheetId, pill.id, title),
                    },
                ],
            },
        ];
    }
    const isMeasure = resolved.role === 'measure';
    const isDiscrete = resolved.kind === 'discrete';
    const numeric = resolved.dataType === 'integer' || resolved.dataType === 'float';
    const continuousAllowed = canBeContinuous(resolved.dataType, resolved.aggregation);

    const groups: MenuGroup[] = [
        {
            items: [
                {
                    key: 'dimension',
                    label: 'Dimension',
                    checked: !isMeasure,
                    command: roleCommand(sheetId, pill.id, title, 'dimension'),
                },
                {
                    key: 'measure',
                    label: 'Measure',
                    checked: isMeasure,
                    command: roleCommand(sheetId, pill.id, title, 'measure'),
                },
            ],
        },
        {
            items: [
                {
                    key: 'discrete',
                    label: 'Discrete',
                    checked: isDiscrete,
                    command: kindCommand(sheetId, pill.id, title, true),
                },
                {
                    key: 'continuous',
                    label: 'Continuous',
                    checked: !isDiscrete,
                    disabled: isDiscrete && !continuousAllowed,
                    command: kindCommand(sheetId, pill.id, title, false),
                },
            ],
        },
    ];

    // A dimension can be aggregated too, which turns it into a measure
    const aggregations = numeric ? numberAggregations : otherAggregations;
    groups.push({
        label: isMeasure ? 'Aggregation' : 'Aggregate as measure',
        items: aggregations.map((aggregation) => ({
            key: `agg-${aggregation}`,
            label: aggregationLabels[aggregation].name,
            checked: isMeasure && resolved.aggregation === aggregation,
            command: aggregationCommand(sheetId, pill.id, title, aggregation),
        })),
    });
    groups.push({
        items: [
            {
                key: 'remove',
                label: 'Remove',
                danger: true,
                command: removePillCommand(sheetId, pill.id, title),
            },
        ],
    });
    return groups;
}

interface PillMenuProps {
    anchor: HTMLElement;
    sheetId: string;
    pill: Pill;
    title: string;
    dataSource: DataSource;
    // Opened with the keyboard: no animation
    instant: boolean;
    onClose(restoreFocus: boolean): void;
}

export function PillMenu({
    anchor,
    sheetId,
    pill,
    title,
    dataSource,
    instant,
    onClose,
}: PillMenuProps) {
    const store = useEditorStore();
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();
    const groups = menuGroups(sheetId, pill, title, dataSource);

    // Sit under the pill, or above it when there is no room below
    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menu) return;
        const box = anchor.getBoundingClientRect();
        const height = menu.offsetHeight;
        const width = menu.offsetWidth;
        const below = box.bottom + 4;
        const top =
            below + height > window.innerHeight - 8 ? Math.max(8, box.top - 4 - height) : below;
        const left = Math.min(box.left, window.innerWidth - width - 8);
        setPosition({ left, top });
    }, [anchor]);

    // Focus the checked aggregation (or the first item) once the menu is placed
    useEffect(() => {
        if (!position) return;
        const menu = menuRef.current;
        const first =
            menu?.querySelector<HTMLElement>(
                '[role^="menuitem"][aria-checked="true"]:not([aria-disabled="true"])',
            ) ?? menu?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])');
        first?.focus();
    }, [position]);

    // Close on a press anywhere else
    useEffect(() => {
        function onPointerDown(event: PointerEvent) {
            const target = event.target as Node;
            if (menuRef.current?.contains(target) || anchor.contains(target)) return;
            onClose(false);
        }
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [anchor, onClose]);

    function choose(item: MenuItem) {
        if (item.disabled) return;
        const removing = item.key === 'remove';
        store.getState().dispatch(item.command);
        onClose(!removing);
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const enabled = Array.from(
            menuRef.current?.querySelectorAll<HTMLElement>(
                '[role^="menuitem"]:not([aria-disabled="true"])',
            ) ?? [],
        );
        const at = enabled.indexOf(document.activeElement as HTMLElement);
        let next: HTMLElement | undefined;
        if (event.key === 'ArrowDown') next = enabled[(at + 1) % enabled.length];
        else if (event.key === 'ArrowUp')
            next = enabled[(at - 1 + enabled.length) % enabled.length];
        else if (event.key === 'Home') next = enabled[0];
        else if (event.key === 'End') next = enabled[enabled.length - 1];
        else if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault();
            onClose(true);
            return;
        }
        if (next) {
            event.preventDefault();
            next.focus();
        }
    }

    return createPortal(
        <div
            ref={menuRef}
            role="menu"
            aria-label={`${title} options`}
            className={instant ? 'dm-menu' : 'dm-menu is-animated'}
            style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
            onKeyDown={onKeyDown}
        >
            {groups.map((group, index) => (
                <div role="group" aria-label={group.label} key={index} className="dm-menu-group">
                    {group.label ? <div className="dm-menu-heading">{group.label}</div> : null}
                    {group.items.map((item) => {
                        const radio = item.checked !== undefined;
                        return (
                            <div
                                key={item.key}
                                role={radio ? 'menuitemradio' : 'menuitem'}
                                aria-checked={radio ? item.checked : undefined}
                                aria-disabled={item.disabled || undefined}
                                tabIndex={-1}
                                className={item.danger ? 'dm-menu-item is-danger' : 'dm-menu-item'}
                                onClick={() => choose(item)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        choose(item);
                                    }
                                }}
                            >
                                <span className="dm-menu-check">
                                    {item.checked ? <Icon name="check" size={12} /> : null}
                                </span>
                                {item.label}
                                {item.key === 'remove' ? (
                                    <kbd className="dm-menu-kbd">Del</kbd>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            ))}
        </div>,
        document.body,
    );
}
