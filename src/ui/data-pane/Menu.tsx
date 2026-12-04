// A small popup menu under an anchor, styled like the pill menu. Arrow keys move, Enter or
// Space picks, Escape or a press elsewhere closes.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

export interface MenuEntry {
    key: string;
    label: string;
    disabled?: boolean;
    onSelect(): void;
}

export interface MenuSection {
    label?: string;
    items: MenuEntry[];
}

interface MenuProps {
    anchor: HTMLElement;
    label: string;
    sections: MenuSection[];
    // Opened with the keyboard: no animation
    instant: boolean;
    onClose(restoreFocus: boolean): void;
}

export function Menu({ anchor, label, sections, instant, onClose }: MenuProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();

    useLayoutEffect(() => {
        const menu = ref.current;
        if (!menu) return;
        const box = anchor.getBoundingClientRect();
        const below = box.bottom + 4;
        const top =
            below + menu.offsetHeight > window.innerHeight - 8
                ? Math.max(8, box.top - 4 - menu.offsetHeight)
                : below;
        const left = Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8));
        setPosition({ left, top });
    }, [anchor]);

    useEffect(() => {
        if (!position) return;
        ref.current
            ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
            ?.focus();
    }, [position]);

    useEffect(() => {
        function onPointerDown(event: PointerEvent) {
            const target = event.target as Node;
            if (ref.current?.contains(target) || anchor.contains(target)) return;
            onClose(false);
        }
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [anchor, onClose]);

    function choose(entry: MenuEntry) {
        if (entry.disabled) return;
        onClose(false);
        entry.onSelect();
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const items = Array.from(
            ref.current?.querySelectorAll<HTMLElement>(
                '[role="menuitem"]:not([aria-disabled="true"])',
            ) ?? [],
        );
        const at = items.indexOf(document.activeElement as HTMLElement);
        let next: HTMLElement | undefined;
        if (event.key === 'ArrowDown') next = items[(at + 1) % items.length];
        else if (event.key === 'ArrowUp') next = items[(at - 1 + items.length) % items.length];
        else if (event.key === 'Home') next = items[0];
        else if (event.key === 'End') next = items[items.length - 1];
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
            ref={ref}
            role="menu"
            aria-label={label}
            className={instant ? 'dm-menu' : 'dm-menu is-animated'}
            style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
            onKeyDown={onKeyDown}
        >
            {sections.map((section, index) => (
                <div role="group" aria-label={section.label} key={index} className="dm-menu-group">
                    {section.label ? <div className="dm-menu-heading">{section.label}</div> : null}
                    {section.items.map((entry) => (
                        <div
                            key={entry.key}
                            role="menuitem"
                            aria-disabled={entry.disabled || undefined}
                            tabIndex={-1}
                            className="dm-menu-item"
                            onClick={() => choose(entry)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    choose(entry);
                                }
                            }}
                        >
                            <span className="dm-menu-check" />
                            {entry.label}
                        </div>
                    ))}
                </div>
            ))}
        </div>,
        document.body,
    );
}
