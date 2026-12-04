import {
    addAction,
    addDashboard,
    addFilter,
    addParameter,
    addSheet,
    removeFilter,
    removeSheet,
    renameSheet,
    setFilterCondition,
    setParameterValue,
    validate,
    type Workbook,
} from '../spec/index.ts';
import { blankWorkbook, deepFreeze, expectValid, sheetOf } from '../spec/testing.ts';
import {
    addPoint,
    addStory,
    applyPointState,
    capturePointState,
    captionPoint,
    duplicatePoint,
    emptyPointState,
    getStory,
    isEmptyState,
    movePoint,
    pointTargets,
    removePoint,
    removeStory,
    renameStory,
    sameValue,
    setPointState,
    setStoryOptions,
    storiesOf,
} from './model.ts';

// Sheet 1 with a Region filter that keeps West, Sheet 2, a dashboard and a parameter
function base(): Workbook {
    let wb = addFilter(blankWorkbook(), 'sheet1', {
        id: 'f1',
        field: 'region',
        stage: 'dimension',
        condition: { kind: 'list', values: ['West'], exclude: false },
    });
    wb = addSheet(wb, { dataSourceId: 'orders', id: 'sheet2', name: 'Sheet 2' });
    wb = addDashboard(wb, { id: 'dashboard1' });
    wb = addParameter(wb, {
        id: 'top',
        name: 'Top N',
        dataType: 'integer',
        value: 5,
        allowed: { kind: 'all' },
    });
    return deepFreeze(wb);
}

// A story with three points: Sheet 1, Sheet 2, the dashboard
function withStory(): Workbook {
    let wb = addStory(base());
    wb = addPoint(wb, 'story1', { target: 'sheet1' });
    wb = addPoint(wb, 'story1', { target: 'sheet2', caption: 'Second' });
    wb = addPoint(wb, 'story1', { target: 'dashboard1' });
    return deepFreeze(wb);
}

const ids = (wb: Workbook) => getStory(wb, 'story1')!.points.map((p) => p.id);

describe('stories', () => {
    it('adds a story at the end of the tab order', () => {
        const wb = addStory(base());
        expect(wb.order).toEqual(['sheet1', 'sheet2', 'dashboard1', 'story1']);
        const story = getStory(wb, 'story1')!;
        expectValid(wb);
        expectValid(withStory());
        expect(story).toMatchObject({ name: 'Story 1', navigator: 'captions', points: [] });
        expect(getStory(addStory(wb), 'story2')?.name).toBe('Story 2');
    });

    it('a workbook without stories has no stories key', () => {
        const wb = removeStory(addStory(base()), 'story1');
        expect('stories' in wb).toBe(false);
        expect(wb).toEqual(base());
    });

    it('spec helpers carry the stories along', () => {
        const story = withStory();
        const wb = renameSheet(story, 'sheet2', 'Renamed');
        expect(storiesOf(wb)).toBe(storiesOf(story));
        expect(wb.order).toContain('story1');
    });

    it('renames, sets options and removes a story', () => {
        let wb = renameStory(withStory(), 'story1', 'Sales story');
        expect(getStory(wb, 'story1')?.name).toBe('Sales story');
        expect(renameStory(wb, 'story1', 'Sales story')).toBe(wb);
        expect(() => renameStory(wb, 'story1', ' ')).toThrow('empty');

        wb = setStoryOptions(wb, 'story1', { navigator: 'dots', showTitle: false });
        expect(getStory(wb, 'story1')).toMatchObject({ navigator: 'dots', showTitle: false });
        expect(setStoryOptions(wb, 'story1', { navigator: 'dots' })).toBe(wb);

        wb = removeStory(wb, 'story1');
        expect(storiesOf(wb)).toEqual([]);
        expect(wb.order).not.toContain('story1');
    });

    it('removing a story removes the go-to actions aimed at it', () => {
        const wb = addAction(withStory(), 'dashboard1', {
            name: 'Go',
            kind: 'goToSheet',
            sources: ['sheet1'],
            target: 'story1',
            trigger: 'select',
        } as never);
        expect(wb.dashboards[0].actions).toHaveLength(1);
        expect(removeStory(wb, 'story1').dashboards[0].actions).toEqual([]);
    });

    it('removing a story removes the navigation buttons aimed at it', () => {
        const wb = withStory();
        const button = {
            node: {
                id: 'n9',
                type: 'item' as const,
                item: { kind: 'navigation' as const, target: 'story1', label: 'Story' },
            },
            x: 0,
            y: 0,
            width: 120,
            height: 32,
        };
        const withButton = {
            ...wb,
            dashboards: wb.dashboards.map((d) => ({ ...d, floating: [button] })),
        };
        expectValid(withButton);
        const removed = removeStory(withButton, 'story1');
        expect(removed.dashboards[0].floating).toEqual([]);
        expectValid(removed);
    });

    it('offers sheets and dashboards as point targets, never stories', () => {
        expect(pointTargets(withStory()).map((t) => t.id)).toEqual([
            'sheet1',
            'sheet2',
            'dashboard1',
        ]);
        expect(() => addPoint(withStory(), 'story1', { target: 'story1' })).toThrow(
            'sheet or dashboard',
        );
    });
});

describe('story points', () => {
    it('adds points with the target name as caption', () => {
        const story = getStory(withStory(), 'story1')!;
        expect(story.points.map((p) => [p.id, p.target, p.caption])).toEqual([
            ['point1', 'sheet1', 'Sheet 1'],
            ['point2', 'sheet2', 'Second'],
            ['point3', 'dashboard1', 'Dashboard 1'],
        ]);
        expect(story.points[0].state).toEqual(emptyPointState());
        const inserted = addPoint(withStory(), 'story1', { target: 'sheet2', at: 1 });
        expect(ids(inserted)).toEqual(['point1', 'point4', 'point2', 'point3']);
    });

    it('duplicates a point right after it, state and caption included', () => {
        let wb = setPointState(withStory(), 'story1', 'point1', {
            ...emptyPointState(),
            parameters: { top: 10 },
        });
        wb = duplicatePoint(wb, 'story1', 'point1');
        const points = getStory(wb, 'story1')!.points;
        expect(points.map((p) => p.id)).toEqual(['point1', 'point4', 'point2', 'point3']);
        expect(points[1]).toEqual({ ...points[0], id: 'point4' });
    });

    it('reorders points', () => {
        const wb = withStory();
        expect(ids(movePoint(wb, 'story1', 2, 0))).toEqual(['point3', 'point1', 'point2']);
        expect(ids(movePoint(wb, 'story1', 0, 2))).toEqual(['point2', 'point3', 'point1']);
        expect(ids(movePoint(wb, 'story1', 0, 9))).toEqual(['point2', 'point3', 'point1']);
        expect(movePoint(wb, 'story1', 1, 1)).toBe(wb);
        expect(() => movePoint(wb, 'story1', 5, 0)).toThrow('No story point');
    });

    it('captions and deletes points', () => {
        let wb = captionPoint(withStory(), 'story1', 'point2', 'West is ahead');
        expect(getStory(wb, 'story1')!.points[1].caption).toBe('West is ahead');
        expect(captionPoint(wb, 'story1', 'point2', 'West is ahead')).toBe(wb);
        wb = removePoint(wb, 'story1', 'point2');
        expect(ids(wb)).toEqual(['point1', 'point3']);
        expect(() => removePoint(wb, 'story1', 'point2')).toThrow('Unknown story point');
    });

    it('a point whose sheet is deleted stays, pointing at nothing', () => {
        const wb = removeSheet(withStory(), 'sheet2');
        expect(getStory(wb, 'story1')!.points[1].target).toBe('sheet2');
        expect(pointTargets(wb).map((t) => t.id)).not.toContain('sheet2');
        // The file still opens; validate() says what's missing
        expect(validate(wb)).toEqual([
            {
                severity: 'warning',
                message: 'Story point shows "sheet2", which is gone',
                path: ['stories', 0, 'points', 1, 'target'],
            },
        ]);
    });
});

describe('point state', () => {
    it('captures only what differs from the workbook', () => {
        const wb = base();
        expect(isEmptyState(capturePointState(wb, wb))).toBe(true);

        let live = setFilterCondition(wb, 'sheet1', 'f1', {
            kind: 'list',
            values: ['East'],
            exclude: false,
        });
        live = addFilter(live, 'sheet2', {
            id: 'f9',
            field: 'category',
            stage: 'dimension',
            condition: { kind: 'list', values: ['Furniture'], exclude: true },
        });
        live = setParameterValue(live, 'top', 3);

        const state = capturePointState(wb, live);
        expect(state.filters).toEqual({
            sheet1: { set: [sheetOf(live).filters[0]], removed: [] },
            sheet2: { set: [sheetOf(live, 'sheet2').filters[0]], removed: [] },
        });
        expect(state.parameters).toEqual({ top: 3 });
        expect(state.highlights).toEqual({});
    });

    it('captures removed filters and highlights that are on', () => {
        const wb = base();
        const match = { fields: [], tuples: [['West']] };
        const state = capturePointState(
            wb,
            removeFilter(wb, 'sheet1', 'f1'),
            new Map([
                ['sheet2', [match]],
                ['sheet1', []],
            ]),
        );
        expect(state.filters).toEqual({ sheet1: { set: [], removed: ['f1'] } });
        expect(state.highlights).toEqual({ sheet2: [match] });
    });

    it('applying the captured state gives back the live view', () => {
        const wb = base();
        let live = setFilterCondition(wb, 'sheet1', 'f1', {
            kind: 'list',
            values: ['East', 'South'],
            exclude: false,
        });
        live = setParameterValue(live, 'top', 8);
        const restored = applyPointState(wb, capturePointState(wb, live));
        expect(restored.sheets).toEqual(live.sheets);
        expect(restored.parameters).toEqual(live.parameters);
        expect(applyPointState(wb, emptyPointState())).toBe(wb);
    });

    it('revert: a live view goes back to the point', () => {
        const wb = base();
        const point = capturePointState(wb, setParameterValue(wb, 'top', 2));
        const shown = applyPointState(wb, point);
        // The reader changes the parameter again, then reverts
        const changed = setParameterValue(shown, 'top', 9);
        expect(sameValue(capturePointState(wb, changed), point)).toBe(false);
        const reverted = applyPointState(wb, point);
        expect(sameValue(capturePointState(wb, reverted), point)).toBe(true);
        expect(reverted.parameters[0].value).toBe(2);
    });

    it('edits to the sheet still reach filters the point leaves alone', () => {
        const wb = base();
        const point = capturePointState(wb, setParameterValue(wb, 'top', 2));
        const edited = setFilterCondition(wb, 'sheet1', 'f1', {
            kind: 'list',
            values: ['Central'],
            exclude: false,
        });
        expect(sheetOf(applyPointState(edited, point)).filters).toEqual(sheetOf(edited).filters);
    });

    it('captures and applies what a set action picked', () => {
        const wb = deepFreeze({
            ...base(),
            dataSources: base().dataSources.map((d) => ({
                ...d,
                fields: [
                    ...d.fields,
                    {
                        id: 'top_regions',
                        name: 'Top regions',
                        dataType: 'boolean',
                        role: 'dimension',
                        kind: 'discrete',
                        defaultAggregation: 'count',
                        source: 'set',
                        of: 'region',
                        definition: { kind: 'fixed', members: ['West'] },
                    },
                ],
            })),
        } as Workbook);
        const live = {
            ...wb,
            dataSources: wb.dataSources.map((d) => ({
                ...d,
                fields: d.fields.map((f) =>
                    f.id === 'top_regions' && f.source === 'set'
                        ? { ...f, definition: { kind: 'fixed' as const, members: ['East'] } }
                        : f,
                ),
            })),
        };
        const state = capturePointState(wb, live);
        expect(state.sets).toEqual({
            [wb.dataSources[0].id]: { top_regions: { kind: 'fixed', members: ['East'] } },
        });
        expect(applyPointState(wb, state).dataSources).toEqual(live.dataSources);
    });

    it('skips patches for sheets and parameters that are gone', () => {
        const state = {
            ...emptyPointState(),
            filters: { gone: { set: [], removed: ['f1'] } },
            parameters: { gone: 1 },
        };
        const wb = base();
        const shown = applyPointState(wb, state);
        expect(shown.sheets).toEqual(wb.sheets);
        expect(shown.parameters).toEqual(wb.parameters);
    });

    it('update keeps the state; the same state again is no change', () => {
        const state = { ...emptyPointState(), parameters: { top: 1 } };
        const wb = setPointState(withStory(), 'story1', 'point3', state);
        expect(getStory(wb, 'story1')!.points[2].state).toEqual(state);
        expect(setPointState(wb, 'story1', 'point3', { ...state })).toBe(wb);
    });
});

describe('sameValue', () => {
    it('compares plain values structurally', () => {
        expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
        expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(sameValue([1, 2], [2, 1])).toBe(false);
        expect(sameValue({ a: null }, { a: 0 })).toBe(false);
        expect(sameValue([], {})).toBe(false);
    });
});
