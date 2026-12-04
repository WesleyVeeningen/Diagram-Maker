// The live state of the story point on screen. The point's sheet or dashboard is drawn
// from a scratch editor store: the workbook with the point's state laid over it. Filter
// cards, parameter controls and dashboard actions change only that scratch copy, never the
// workbook, so a reader can play with a point and the story stays as it was. The editor
// reads the difference back (`captured`) for Update; Revert throws the scratch copy away.
import { useMemo, useState } from 'react';
import { useStore } from 'zustand';
import { dashboardSheets } from '../dashboard/actions/index.ts';
import type { Id, Workbook } from '../spec/index.ts';
import { zoneActionState } from '../ui/dashboard/events.ts';
import { createEditorStore, type EditorStore } from '../ui/store/editorStore.ts';
import {
    applyPointState,
    capturePointState,
    pointHighlights,
    sameValue,
    type HighlightsLike,
} from './model.ts';
import type { PointState, StoryPoint } from './schema.ts';

export interface LivePoint {
    // The scratch store the point is drawn from; undefined when the story has no points
    store: EditorStore | undefined;
    // Bumped by revert, so the canvas starts over (selections included)
    revision: number;
    // What the reader changed on top of the workbook, as a point state
    captured: PointState | undefined;
    // The view differs from what the point keeps
    dirty: boolean;
    revert(): void;
}

// Highlights that belong to this point: the ones on the sheets of its dashboard
function ownHighlights(
    workbook: Workbook,
    target: Id,
    highlights: HighlightsLike,
): HighlightsLike | undefined {
    const dashboard = workbook.dashboards.find((d) => d.id === target);
    if (!dashboard) return undefined;
    const sheets = new Set(dashboardSheets(dashboard));
    return new Map([...highlights].filter(([sheetId]) => sheets.has(sheetId)));
}

export function useLivePoint(base: Workbook, point: StoryPoint | undefined): LivePoint {
    const [revision, setRevision] = useState(0);

    // The workbook as the point shows it. Remade for a new point, a new state (Update, undo)
    // or a change to the sheets under it; edits to the story itself (captions, order) keep it.
    const seed = useMemo(
        () => (point ? applyPointState(base, point.state) : undefined),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [point?.state, base.sheets, base.parameters, base.dataSources, base.dashboards],
    );
    // What the point keeps, as it applies today: overrides that now match the workbook, or
    // whose sheet, filter or parameter is gone, drop out, so they never count as a change
    const kept = useMemo(
        () =>
            point && seed
                ? capturePointState(
                      base,
                      seed,
                      ownHighlights(base, point.target, pointHighlights(point.state)),
                  )
                : undefined,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [seed, point?.target],
    );

    // A fresh scratch copy of the seed, again after a revert
    const store = useMemo(
        () => (point && seed ? createEditorStore(seed, { activeId: point.target }) : undefined),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [seed, point?.id, point?.target, revision],
    );

    const live = useStore(store ?? emptyStore, (s) => s.workbook);
    const highlights = useStore(zoneActionState, (s) => s.highlights);
    const captured = useMemo(
        () =>
            store && point
                ? capturePointState(base, live, ownHighlights(base, point.target, highlights))
                : undefined,
        // Only the parts capturePointState reads
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            store,
            live,
            highlights,
            base.sheets,
            base.parameters,
            base.dataSources,
            base.dashboards,
            point?.target,
        ],
    );

    return {
        store,
        revision,
        captured,
        dirty: !!captured && !!kept && !sameValue(captured, kept),
        revert: () => setRevision((n) => n + 1),
    };
}

// useStore needs a store even when there is no point
const emptyStore = createEditorStore({
    version: 1,
    dataSources: [],
    parameters: [],
    sheets: [],
    dashboards: [],
    order: [],
});
