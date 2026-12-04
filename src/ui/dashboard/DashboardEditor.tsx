// The dashboard on screen: the pane on the left, the canvas in the work area, and the ghost
// that follows a drag. Mounted by the editor shell when a dashboard tab is active, keyed by
// the dashboard, so another dashboard starts with nothing selected.
import './dashboard.css';
import { useMemo, useState } from 'react';
import type { SolvedLayout } from '../../dashboard/index.ts';
import type { Dashboard, Id } from '../../spec/index.ts';
import { useDataSession } from '../canvas/session.ts';
import { useEditor } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { ActionMenu } from './ActionMenu.tsx';
import { DashboardCanvas } from './DashboardCanvas.tsx';
import { DashboardPane } from './DashboardPane.tsx';
import { useDashboardDrag } from './dragState.ts';
import { createSharedQuery } from './queryCache.ts';
import { useDashboardActions } from './useDashboardActions.ts';

// The chip under the pointer while a sheet, object or tiled tile is dragged
function DragGhost() {
    const drag = useDashboardDrag((s) => s.drag);
    if (!drag) return null;
    return (
        <div
            className="dm-dash-ghost"
            aria-hidden="true"
            style={{ transform: `translate(${drag.client.x + 12}px, ${drag.client.y + 12}px)` }}
        >
            <Icon
                name={
                    drag.subject.kind === 'new' && drag.subject.item.kind !== 'sheet'
                        ? 'plus'
                        : 'sheet'
                }
                size={14}
            />
            {drag.label}
            {drag.shift ? <span className="dm-dash-ghost-tag">Shift</span> : null}
        </div>
    );
}

export function DashboardEditor({ dashboard }: { dashboard: Dashboard }) {
    const session = useDataSession();
    const workbook = useEditor((s) => s.workbook);
    const [selectedId, setSelectedId] = useState<Id>();
    const [floatingByDefault, setFloatingByDefault] = useState(false);
    const [layout, setLayout] = useState<SolvedLayout | null>(null);
    // Clicks and hovers on the marks run the dashboard's actions (#28)
    const actions = useDashboardActions(dashboard.id);

    // One cache for every zone. A reloaded or changed data source makes a new array, and
    // with it a fresh cache, so old rows never show.
    const dataSources = workbook.dataSources;
    const shared = useMemo(
        () => createSharedQuery((sql, signal) => session.query(sql, signal)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [session, dataSources],
    );

    // A selection that was undone away is no selection
    const selected =
        selectedId && layout?.zones.some((z) => z.nodeId === selectedId) ? selectedId : undefined;

    return (
        <>
            <DashboardPane
                dashboard={dashboard}
                workbook={workbook}
                layout={layout}
                selectedId={selected}
                onSelect={setSelectedId}
                floatingByDefault={floatingByDefault}
                onFloatingByDefault={setFloatingByDefault}
            />
            <main className="dm-dash-work" aria-label={dashboard.name}>
                <DashboardCanvas
                    dashboard={dashboard}
                    workbook={workbook}
                    shared={shared}
                    selectedId={selected}
                    onSelect={setSelectedId}
                    floatingByDefault={floatingByDefault}
                    onLayout={setLayout}
                />
            </main>
            <DragGhost />
            {actions.menu ? (
                <ActionMenu
                    menu={actions.menu}
                    runner={actions.runner}
                    onClose={actions.closeMenu}
                />
            ) : null}
        </>
    );
}
