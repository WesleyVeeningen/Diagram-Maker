// Stories in .dmw and .dmwx files. Stories are part of the spec, so these go through
// migrate() and validate() like everything else in the file; nothing here is special-cased.
import { readFileSync } from 'node:fs';
import path from 'node:path';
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

function opened(text: string): { value: Workbook; diagnostics: unknown[] } {
    const result = openWorkbook(text);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    return result;
}

describe('stories in a workbook file', () => {
    it('a .dmw keeps stories as a top-level list with their ids in the tab order', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        expect(json.stories).toHaveLength(1);
        expect(json.order[0]).toBe('story1');
    });

    it('saves and reopens a .dmw with its stories and tab order', () => {
        const wb = withStory();
        const reopened = opened(saveWorkbook(wb));
        expect(reopened.diagnostics).toEqual([]);
        expect(reopened.value).toEqual(wb);
        expect(getStory(reopened.value, 'story1')?.points[1].caption).toBe('All of it together');
    });

    it('a workbook without stories opens exactly as before', () => {
        const reopened = opened(saveWorkbook(base));
        expect(reopened.value).toEqual(base);
        expect('stories' in reopened.value).toBe(false);
    });

    it('packs and unpacks a .dmwx with its stories', async () => {
        const wb = withStory();
        const bytes = await packWorkbook(wb, async () => new Uint8Array([1, 2, 3]));
        const unpacked = unpackWorkbook(bytes);
        if (!unpacked.ok) throw new Error(unpacked.diagnostics[0].message);
        expect(unpacked.value.workbook).toEqual(wb);
    });

    // Written by the code in #76, before stories were in the spec: two stories between the
    // tabs, filter patches (one written by an action), a parameter value, set members,
    // highlights, a fixed size, and a go-to action aimed at a story
    it('opens a .dmw saved by the first stories release unchanged', () => {
        const text = readFileSync(
            path.resolve(import.meta.dirname, 'fixtures/saved-by-76.dmw'),
            'utf8',
        );
        const reopened = opened(text);
        expect(reopened.diagnostics).toEqual([]);
        expect(reopened.value).toEqual(JSON.parse(text));
        expect(saveWorkbook(reopened.value)).toBe(text);
        expect(storiesOf(reopened.value).map((s) => s.points.length)).toEqual([3, 1]);
    });

    it('a story that doesn’t match the schema fails the open, like any other part', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        json.stories[0].navigator = 'carousel';
        const result = openWorkbook(JSON.stringify(json));
        expect(result.ok).toBe(false);
        expect(result.diagnostics[0].message).toMatch(/stories\.0\.navigator/);
    });

    it('opens with diagnostics for repeated point ids, clashing ids and missing targets', () => {
        const json = JSON.parse(saveWorkbook(withStory()));
        json.stories[0].points[1].id = 'point1';
        json.stories.push({ ...json.stories[0], id: 'extra', points: [] });
        json.stories[0].points.push({ ...json.stories[0].points[0], id: 'p3', target: 'gone' });
        const reopened = opened(JSON.stringify(json));
        expect(reopened.diagnostics).toEqual([
            expect.objectContaining({
                severity: 'error',
                message: 'Duplicate sheet, dashboard or story id "extra"',
            }),
            expect.objectContaining({
                severity: 'error',
                message: 'Duplicate story point id "point1"',
                path: ['stories', 0, 'points'],
            }),
            expect.objectContaining({
                severity: 'warning',
                path: ['stories', 0, 'points', 2, 'target'],
            }),
        ]);
    });
});
