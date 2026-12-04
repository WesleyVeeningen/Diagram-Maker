// The menu on a pill: Discrete / Continuous, Dimension / Measure, aggregation, the quick
// table calcs and Remove. Opens under the pill. Arrow keys move, Enter or Space picks, Escape closes.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
    canBeContinuous,
    isDateType,
    resolvePill,
    type Aggregation,
    type DataSource,
    type DateTrunc,
    type Parameter,
    type Pill,
    type Sheet,
} from '../../spec/index.ts';
import {
    aggregationCommand,
    dateCommand,
    kindCommand,
    removePillCommand,
    roleCommand,
} from '../commands.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { aggregationLabels } from '../labels.ts';
import type { Command } from '../store/editorStore.ts';
import {
    isTableCalcField,
    quickCalcs,
    quickTableCalc,
    tableCalcCommand,
} from '../table-calc/options.ts';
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
const dateLevels: { level: DateTrunc; label: string }[] = [
    { level: 'year', label: 'Year' },
    { level: 'quarter', label: 'Quarter' },
    { level: 'month', label: 'Month' },
    { level: 'day', label: 'Day' },
];

interface MenuItem {
    key: string;
    label: string;
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    // A store command, or the table calc dialog to open
    command: Command | 'editTableCalc';
}

interface MenuGroup {
    label?: string;
    items: MenuItem[];
}

function menuGroups(
    sheet: Sheet,
    pill: Pill,
    title: string,
    dataSource: DataSource,
    parameters: Parameter[],
): MenuGroup[] {
    const sheetId = sheet.id;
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

    // A date dimension picks its level: a part (May, discrete) or a value (May 2024, continuous)
    if (!isMeasure && isDateType(resolved.dataType)) {
        const date = pill.date;
        for (const mode of ['part', 'trunc'] as const) {
            groups.push({
                label: mode === 'part' ? 'Date part' : 'Date value',
                items: dateLevels.map(({ level, label }) => ({
                    key: `date-${mode}-${level}`,
                    label,
                    checked:
                        mode === 'part'
                            ? date?.mode === 'part' && date.part === level
                            : date?.mode === 'trunc' && date.level === level,
                    command: dateCommand(
                        sheetId,
                        pill.id,
                        title,
                        mode === 'part' ? { mode, part: level } : { mode, level },
                        `${mode === 'part' ? '' : 'continuous '}${label}`,
                    ),
                })),
            });
        }
    }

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

    // Table calcs run on measures, and on calculated fields that are table calcs already
    const field = dataSource.fields.find((f) => f.id === pill.field);
    const formula = isTableCalcField(field, dataSource, parameters);
    if (isMeasure || formula) {
        const current = pill.tableCalc?.quick?.type;
        const items: MenuItem[] = quickCalcs.map((calc) => ({
            key: `tc-${calc.type}`,
            label: calc.label,
            checked: current === calc.type,
            command: tableCalcCommand(
                sheetId,
                pill.id,
                title,
                quickTableCalc(pill, calc.quick, sheet, dataSource),
                `${calc.label} on ${title}`,
            ),
        }));
        items.push({
            key: 'tc-edit',
            label: 'Edit table calculation…',
            command: 'editTableCalc',
        });
        if (pill.tableCalc) {
            items.push({
                key: 'tc-clear',
                label: 'Clear table calculation',
                command: tableCalcCommand(sheetId, pill.id, title, undefined),
            });
        }
        groups.push({ label: 'Quick table calculation', items });
    }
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
    sheet: Sheet;
    pill: Pill;
    title: string;
    dataSource: DataSource;
    // Opened with the keyboard: no animation
    instant: boolean;
    onClose(restoreFocus: boolean): void;
    // "Edit table calculation…": the pill opens the dialog once the menu is gone
    onEditTableCalc(): void;
}

export function PillMenu({
    anchor,
    sheet,
    pill,
    title,
    dataSource,
    instant,
    onClose,
    onEditTableCalc,
}: PillMenuProps) {
    const store = useEditorStore();
    const parameters = useEditor((s) => s.workbook.parameters);
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();
    const groups = menuGroups(sheet, pill, title, dataSource, parameters);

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
        if (item.command === 'editTableCalc') {
            onEditTableCalc();
            return;
        }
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
