import { addDashboard, addParameter, addSheet, type Workbook } from '../spec/index.ts';
import { blankWorkbook } from '../spec/testing.ts';
import { createEditorStore } from '../ui/store/editorStore.ts';
import {
    addPointCommand,
    addStoryCommand,
    captionPointCommand,
    duplicatePointCommand,
    movePointCommand,
    removePointCommand,
    removeStoryCommand,
    renameStoryCommand,
    storyOptionsCommand,
    updatePointCommand,
} from './commands.ts';
import { applyPointState, capturePointState, emptyPointState, getStory } from './model.ts';

function base(): Workbook {
    let wb = addSheet(blankWorkbook(), { dataSourceId: 'orders', id: 'sheet2', name: 'Sheet 2' });
    wb = addDashboard(wb, { id: 'dashboard1' });
    return addParameter(wb, {
        id: 'top',
        name: 'Top N',
        dataType: 'integer',
        value: 5,
        allowed: { kind: 'all' },
    });
}

// A store on a fresh workbook with a clock the test moves
function setup() {
    let now = 0;
    const store = createEditorStore(base(), { now: () => (now += 1000) });
    return {
        store,
        tick: (ms: number) => (now += ms - 1000),
        story: () => getStory(store.getState().workbook, 'story1'),
        points: () => getStory(store.getState().workbook, 'story1')?.points.map((p) => p.id),
    };
}

describe('story commands', () => {
    it('add story is one undo step and opens the new story', () => {
        const { store, story } = setup();
        store.getState().dispatch(addStoryCommand());
        expect(store.getState().activeId).toBe('story1');
        expect(store.getState().lastChange).toBe('New story');
        store.getState().undo();
        expect(story()).toBeUndefined();
        expect(store.getState().activeId).toBe('sheet1');
        store.getState().redo();
        expect(store.getState().activeId).toBe('story1');
    });

    it('add, duplicate, reorder and delete points, each one undo step', () => {
        const { store, points } = setup();
        const dispatch = store.getState().dispatch;
        dispatch(addStoryCommand());
        dispatch(addPointCommand('story1', { target: 'sheet1' }));
        dispatch(addPointCommand('story1', { target: 'sheet2' }));
        dispatch(addPointCommand('story1', { target: 'dashboard1' }));
        expect(points()).toEqual(['point1', 'point2', 'point3']);

        dispatch(movePointCommand('story1', 2, 0));
        expect(points()).toEqual(['point3', 'point1', 'point2']);
        dispatch(duplicatePointCommand('story1', 'point1'));
        expect(points()).toEqual(['point3', 'point1', 'point4', 'point2']);
        dispatch(removePointCommand('story1', 'point2'));
        expect(points()).toEqual(['point3', 'point1', 'point4']);

        store.getState().undo();
        expect(points()).toEqual(['point3', 'point1', 'point4', 'point2']);
        store.getState().undo();
        store.getState().undo();
        expect(points()).toEqual(['point1', 'point2', 'point3']);
        expect(store.getState().history.past).toHaveLength(4);
    });

    it('a move to the same place adds no undo step', () => {
        const { store } = setup();
        store.getState().dispatch(addStoryCommand());
        store.getState().dispatch(addPointCommand('story1', { target: 'sheet1' }));
        expect(store.getState().dispatch(movePointCommand('story1', 0, 0))).toBe(false);
    });

    it('typing a caption is one undo step', () => {
        const { store, story, tick } = setup();
        store.getState().dispatch(addStoryCommand());
        store.getState().dispatch(addPointCommand('story1', { target: 'sheet1' }));
        for (const caption of ['W', 'We', 'West']) {
            tick(100);
            store.getState().dispatch(captionPointCommand('story1', 'point1', caption));
        }
        expect(story()?.points[0].caption).toBe('West');
        store.getState().undo();
        expect(story()?.points[0].caption).toBe('Sheet 1');
    });

    it('update stores the live view; undo takes it back', () => {
        const { store, story } = setup();
        store.getState().dispatch(addStoryCommand());
        store.getState().dispatch(addPointCommand('story1', { target: 'sheet1' }));
        const wb = store.getState().workbook;
        const live = { ...wb, parameters: [{ ...wb.parameters[0], value: 3 }] };
        const state = capturePointState(wb, live);

        expect(store.getState().dispatch(updatePointCommand('story1', 'point1', state))).toBe(true);
        expect(story()?.points[0].state.parameters).toEqual({ top: 3 });
        // Update again without changes: nothing to undo
        expect(store.getState().dispatch(updatePointCommand('story1', 'point1', state))).toBe(
            false,
        );
        // What the point shows now is the live view
        expect(
            applyPointState(store.getState().workbook, story()!.points[0].state).parameters,
        ).toEqual(live.parameters);

        store.getState().undo();
        expect(story()?.points[0].state).toEqual(emptyPointState());
    });

    it('rename, options and delete story', () => {
        const { store, story } = setup();
        store.getState().dispatch(addStoryCommand());
        store.getState().dispatch(renameStoryCommand('story1', 'Sales'));
        store
            .getState()
            .dispatch(
                storyOptionsCommand('story1', 'Navigator: numbers', { navigator: 'numbers' }),
            );
        expect(story()).toMatchObject({ name: 'Sales', navigator: 'numbers' });

        store.getState().dispatch(removeStoryCommand(store.getState().workbook, 'story1'));
        expect(story()).toBeUndefined();
        expect(store.getState().activeId).toBe('dashboard1');
        store.getState().undo();
        expect(story()?.name).toBe('Sales');
        expect(store.getState().activeId).toBe('story1');
    });
});
