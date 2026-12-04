// One story point on screen, live and interactive: its sheet or dashboard, drawn from the
// scratch store useLivePoint made, with the point's highlights put back.
import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { Id } from '../spec/index.ts';
import { EditorContext } from '../ui/context.ts';
import { onZoneMarkEvent, zoneActionState } from '../ui/dashboard/events.ts';
import type { EditorStore } from '../ui/store/editorStore.ts';
import { SheetPage } from '../viewer/SheetPage.tsx';
import { ViewerDashboard } from '../viewer/ViewerDashboard.tsx';
import { pointHighlights } from './model.ts';
import type { StoryPoint } from './schema.ts';

interface PointCanvasProps {
    store: EditorStore;
    point: StoryPoint;
    // Which way the story moved to get here: the point slides in from that side
    direction: -1 | 0 | 1;
    onNavigate(id: Id): void;
}

// The sheet or dashboard of one point. Keyed by the caller per point and revision, so each
// one mounts fresh and plays the enter transition (stories.css).
export function PointCanvas({ store, point, direction, onNavigate }: PointCanvasProps) {
    const workbook = useStore(store, (s) => s.workbook);
    const dashboard = workbook.dashboards.find((d) => d.id === point.target);
    const sheet = workbook.sheets.find((s) => s.id === point.target);

    // Put the point's highlights back. This runs after the dashboard below has mounted and
    // cleared the highlights of whatever was on screen before.
    useEffect(() => {
        const restored = pointHighlights(point.state);
        zoneActionState.setState({ highlights: restored });
        // The action runner doesn't know about highlights put back this way, so it won't take
        // them away when the selection changes. After a selection here, if the runner didn't
        // publish highlights of its own, the restored ones go.
        const stop = onZoneMarkEvent((event) => {
            if (event.kind !== 'select' || event.dashboardId !== point.target) return;
            queueMicrotask(() => {
                if (zoneActionState.getState().highlights === restored) {
                    zoneActionState.setState({ highlights: new Map() });
                }
            });
        });
        return () => {
            stop();
            zoneActionState.setState({ highlights: new Map() });
        };
    }, [store, point.state, point.target]);

    return (
        <div
            className="dm-story-point"
            data-direction={direction}
            data-testid="story-point"
            data-point-id={point.id}
        >
            <EditorContext.Provider value={store}>
                {dashboard ? (
                    <ViewerDashboard
                        dashboard={dashboard}
                        workbook={workbook}
                        onNavigate={onNavigate}
                    />
                ) : sheet ? (
                    <SheetPage sheet={sheet} workbook={workbook} />
                ) : (
                    <div className="dm-story-empty">
                        <p className="dm-zone-message">
                            This point shows a sheet that isn’t in the workbook anymore
                        </p>
                    </div>
                )}
            </EditorContext.Provider>
        </div>
    );
}
