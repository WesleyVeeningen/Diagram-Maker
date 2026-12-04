// Edit or remove an analytics item: opened by right-clicking its line on the view or its
// row in the pane. Same menu look and keys as the pill menu.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

export function ItemMenu({
    x,
    y,
    label,
    onEdit,
    onRemove,
    onClose,
}: {
    x: number;
    y: number;
    label: string;
    onEdit(): void;
    onRemove(): void;
    onClose(): void;
}) {
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();

    // At the pointer, kept inside the window
    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menu) return;
        const left = Math.min(x, window.innerWidth - menu.offsetWidth - 8);
        const top = Math.min(y, window.innerHeight - menu.offsetHeight - 8);
        setPosition({ left: Math.max(8, left), top: Math.max(8, top) });
    }, [x, y]);

    useEffect(() => {
        if (position) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }, [position]);

    useEffect(() => {
        function onPointerDown(event: PointerEvent) {
            if (!menuRef.current?.contains(event.target as Node)) onClose();
        }
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [onClose]);

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const items = [
            ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
        ];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(at + step + items.length) % items.length]?.focus();
        } else if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault();
            onClose();
        }
    }

    const item = (text: string, action: () => void, danger = false) => (
        <div
            role="menuitem"
            tabIndex={-1}
            className={danger ? 'dm-menu-item is-danger' : 'dm-menu-item'}
            onClick={action}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    action();
                }
            }}
        >
            <span className="dm-menu-check" />
            {text}
        </div>
    );

    return createPortal(
        <div
            ref={menuRef}
            role="menu"
            aria-label={`${label} options`}
            className="dm-menu is-animated"
            style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
            onKeyDown={onKeyDown}
            data-testid="analytics-menu"
        >
            <div role="group" className="dm-menu-group">
                {item('Edit…', onEdit)}
                {item('Remove', onRemove, true)}
            </div>
        </div>,
        document.body,
    );
}
