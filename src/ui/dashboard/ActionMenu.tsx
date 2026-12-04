// Menu actions (run on: Menu): after a selection, a small menu at the pointer lists the
// actions that can run on it. Picking one runs it; Escape or a press elsewhere closes it.
import { useEffect, useRef } from 'react';
import type { ActionRunner } from '../../dashboard/actions/index.ts';
import type { ActionMenuState } from './useDashboardActions.ts';

export function ActionMenu({
    menu,
    runner,
    onClose,
}: {
    menu: ActionMenuState;
    runner: ActionRunner;
    onClose(): void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    useEffect(() => {
        closeRef.current = onClose;
    });

    useEffect(() => {
        ref.current?.querySelector('button')?.focus({ preventScroll: true });
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') closeRef.current();
        };
        const onDown = (event: PointerEvent) => {
            if (!ref.current?.contains(event.target as Node)) closeRef.current();
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('pointerdown', onDown, true);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('pointerdown', onDown, true);
        };
    }, []);

    // Keep it on screen
    const x = Math.min(menu.point.x + 6, window.innerWidth - 220);
    const y = Math.min(menu.point.y + 6, window.innerHeight - 40 * menu.actions.length - 16);

    return (
        <div
            ref={ref}
            className="dm-action-menu"
            role="menu"
            aria-label="Actions"
            data-testid="action-menu"
            style={{ left: x, top: y }}
        >
            {menu.actions.map((action) => (
                <button
                    key={action.id}
                    type="button"
                    role="menuitem"
                    className="dm-action-menu-item"
                    onClick={() => {
                        runner.run({ ...menu.event, kind: 'menu', actionId: action.id });
                        onClose();
                    }}
                >
                    {action.name}
                </button>
            ))}
        </div>
    );
}
