import { addDashboard, addSheet, examples, type Workbook } from '../spec/index.ts';
import { openWorkbook, packWorkbook, saveWorkbook, unpackWorkbook } from '../workbook/index.ts';
import { addPoint, addStory, captionPoint, getStory, setPointState, storiesOf } from './model.ts';

const base = examples[0].workbook;

function withStory(): Workbook {
    let wb = addSheet(base, { dataSourceId: base.dataSources[0].id, id: 'extra', name: 'Extra' });
    wb = addDashboard(wb, { id: 'dash' });
    wb = addStory(wb, { name: 'Sales story' });
    wb = addPoint(wb, 'story1', { target: wb.sheets[0].id });
    wb = addPoint(wb, 'story1', { target: 'dash' });
    wb = captionPoint(wb, 'story1', 'point2', 'All of it together');
    wb = setPointState(wb, 'story1', 'point1', {
        filters: {},
        parameters: {},
        highlights: { extra: [{ fields: [], tuples: [['West']] }] },
        sets: {},
    });
    // A story that isn't last in the tab order
    return { ...wb, order: ['story1', ...wb.order.filter((id) => id !== 'story1')] };
}

describe('stories in a workbook file', () => {
    it('a .dmw keeps stories as a top-level list with their ids in the tab order', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        expect(json.stories).toHaveLength(1);
        expect(json.order[0]).toBe('story1');
    });

    it('saves and reopens a .dmw with its stories and tab order', () => {
        const wb = withStory();
        const opened = openWorkbook(saveWorkbook(wb));
        if (!opened.ok) throw new Error(opened.diagnostics[0].message);
        expect(opened.diagnostics).toEqual([]);
        expect(opened.value).toEqual(wb);
        expect(getStory(opened.value, 'story1')?.points[1].caption).toBe('All of it together');
    });

    it('a workbook without stories opens exactly as before', () => {
        const opened = openWorkbook(saveWorkbook(base));
        expect(opened.ok && opened.value).toEqual(base);
        expect(opened.ok && 'stories' in opened.value).toBe(false);
    });

    it('packs and unpacks a .dmwx with its stories', async () => {
        const wb = withStory();
        const bytes = await packWorkbook(wb, async () => new Uint8Array([1, 2, 3]));
        const unpacked = unpackWorkbook(bytes);
        if (!unpacked.ok) throw new Error(unpacked.diagnostics[0].message);
        expect(unpacked.value.workbook).toEqual(wb);
    });

    it('a story that doesn’t match the schema is left out; the others open', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        json.stories.push({ ...json.stories[0], id: 'story2', name: 'Second' });
        json.order.push('story2');
        json.stories[0].navigator = 'carousel';
        const opened = openWorkbook(JSON.stringify(json));
        if (!opened.ok) throw new Error('should open');
        expect(storiesOf(opened.value).map((s) => s.id)).toEqual(['story2']);
        expect(opened.value.order).not.toContain('story1');
        expect(opened.value.order).toContain('story2');
        expect(opened.diagnostics).toEqual([
            expect.objectContaining({ severity: 'warning', path: ['stories', 0, 'navigator'] }),
        ]);
    });

    it('drops a repeated point id, keeping the first', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        json.stories[0].points[1].id = 'point1';
        const opened = openWorkbook(JSON.stringify(json));
        if (!opened.ok) throw new Error('should open');
        expect(storiesOf(opened.value)[0].points.map((p) => p.id)).toEqual(['point1']);
        expect(opened.diagnostics.map((d) => d.path)).toEqual([['stories', 0, 'points', 1]]);
    });

    it('warns about a point whose sheet is gone, and about clashing ids', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        json.stories[0].points[1].target = 'nowhere';
        json.stories.push({ ...json.stories[0], id: 'dash', points: [] });
        const opened = openWorkbook(JSON.stringify(json));
        if (!opened.ok) throw new Error('should open');
        expect(opened.diagnostics.map((d) => d.path)).toEqual([
            ['stories', 0, 'points', 1, 'target'],
            ['stories', 1],
        ]);
        expect(storiesOf(opened.value).map((s) => s.id)).toEqual(['story1']);
        // The dashboard keeps its tab
        expect(opened.value.order).toContain('dash');
    });
});
