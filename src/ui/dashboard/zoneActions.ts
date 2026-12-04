// What a chart on a dashboard does for actions (#28), shared by the editor's zones and the
// viewer's charts: read picked marks back as field values, show the highlight that
// actions aim at its sheet, and drop its selection when an undo took the effect away.
import { useEffect, useRef, type RefObject } from 'react';
import { useStore } from 'zustand';
import {
    describeMarks,
    highlightKeys,
    NO_MATCH_KEY,
    type ActionMark,
    type MarkField,
} from '../../dashboard/actions/index.ts';
import type { Chart, MarkKey, Size } from '../../render/index.ts';
import type { Id } from '../../spec/index.ts';
import type { View } from '../canvas/pipeline.ts';
import { zoneActionState } from './events.ts';

// The marks with these keys as field values. Empty until the chart has drawn.
export function zoneMarks(
    view: View | undefined,
    chart: Chart | null,
    keys: MarkKey[],
): { fields?: MarkField[]; marks?: ActionMark[] } {
    const scene = chart?.scene;
    if (!view || !scene) return {};
    return describeMarks({ columns: view.columns, rows: view.input.rows }, scene.marks, keys);
}

// Highlight actions aimed at this sheet: the marks with matching values stand out. Worked
// out again after every draw, since a re-query brings other marks.
export function useActionHighlight(
    sheetId: Id,
    chartRef: RefObject<Chart | null>,
    view: View | undefined,
    size: Size | null,
): RefObject<MarkKey[]> {
    const matches = useStore(zoneActionState, (s) => s.highlights.get(sheetId));
    // Only take back a highlight this set, so a legend's own highlight stays
    const applied = useRef(false);
    // The keys it highlighted last, for the e2e tests
    const keys = useRef<MarkKey[]>([]);
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        const scene = chart.scene;
        if (!matches?.length || !view || !scene) {
            if (applied.current) chart.setHighlight([]);
            applied.current = false;
            keys.current = [];
            return;
        }
        applied.current = true;
        const { fields, marks } = describeMarks(
            { columns: view.columns, rows: view.input.rows },
            scene.marks,
        );
        keys.current = highlightKeys(matches, fields, marks) ?? [];
        chart.setHighlight(keys.current);
    }, [chartRef, matches, view, size]);
    return keys;
}

// After an undo or redo, the selection follows the action filters it made: the marks
// they keep are selected again, or nothing when the filters are gone. Applied once per
// sync, as soon as the chart has drawn.
export function useSelectionSync(
    sheetId: Id,
    chartRef: RefObject<Chart | null>,
    view: View | undefined,
) {
    const sync = useStore(zoneActionState, (s) => s.selectionSync);
    const applied = useRef(0);
    useEffect(() => {
        const chart = chartRef.current;
        const scene = chart?.scene;
        if (sync.n === applied.current || !chart || !scene || !view) return;
        applied.current = sync.n;
        if (!sync.matches.has(sheetId)) return;
        const match = sync.matches.get(sheetId);
        const { fields, marks } = describeMarks(
            { columns: view.columns, rows: view.input.rows },
            scene.marks,
        );
        const keys = match ? highlightKeys([match], fields, marks) : null;
        chart.setSelection(keys && keys[0] !== NO_MATCH_KEY ? keys : []);
    }, [chartRef, sheetId, sync, view]);
}
