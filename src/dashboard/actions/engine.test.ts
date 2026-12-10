// The engine and the runner without a database: ordering, triggers, highlight matching,
// go to sheet, URLs, the runner's undo/transient split, and the editing helpers.
import {
    addDashboard,
    addDataSource,
    addFieldToShelf,
    addParameter,
    addSheet,
    createWorkbook,
    ordersDataSource,
    type Action,
    type Dashboard,
    type Workbook,
} from '../../spec/index.ts';
import { addTiled } from '../layout/index.ts';
import {
    actionProblem,
    buildUrl,
    createActionRunner,
    highlightKeys,
    highlightMatch,
    menuActions,
    newAction,
    NO_MATCH_KEY,
    runActions,
    saveAction,
    sortActions,
    sourceSelection,
    toggleUseAsFilter,
    filterFromSheetAction,
    type ActionEvent,
    type HighlightState,
    type MarkField,
} from './index.ts';
import { aggregateValues, datePartOf } from './values.ts';

const regionField: MarkField = { field: 'region', role: 'dimension', dataType: 'string' };
const salesField: MarkField = {
    field: 'sales',
    role: 'measure',
    aggregation: 'sum',
    dataType: 'float',
};

function select(
    regions: string[],
    kind: ActionEvent['kind'] = 'select',
    sheetId = 'regions',
): ActionEvent {
    return {
        kind,
        dashboardId: 'dash',
        sheetId,
        fields: [regionField, salesField],
        marks: regions.map((r, i) => ({ key: [r], values: [r, 100 * (i + 1)] })),
    };
}

function base(): Workbook {
    let wb = addDataSource(createWorkbook(), ordersDataSource);
    for (const id of ['regions', 'categories']) {
        wb = addSheet(wb, { dataSourceId: 'orders', id, name: id });
        wb = addFieldToShelf(wb, id, id === 'regions' ? 'region' : 'category', { shelf: 'rows' });
        wb = addFieldToShelf(wb, id, 'sales', { shelf: 'columns' });
    }
    wb = addDashboard(wb, { id: 'dash', name: 'Dash' });
    return {
        ...wb,
        dashboards: wb.dashboards.map((d) => {
            let next: Dashboard = d;
            for (const sheetId of ['regions', 'categories'])
                next = addTiled(
                    next,
                    { kind: 'sheet', sheetId, fit: 'entire', showTitle: true },
                    {
                        nodeId: next.root.id,
                        edge:
                            next.root.type === 'container' && next.root.children.length === 0
                                ? 'fill'
                                : 'right',
                    },
                );
            return next;
        }),
    };
}

const filter = (changes: Partial<Extract<Action, { kind: 'filter' }>> = {}): Action => ({
    id: 'f1',
    name: 'Filter',
    kind: 'filter',
    sources: ['regions'],
    runOn: 'select',
    targets: ['categories'],
    singleSelectOnly: false,
    fields: { mode: 'all' },
    onClear: 'showAll',
    ...changes,
});

const highlight = (changes: Partial<Extract<Action, { kind: 'highlight' }>> = {}): Action => ({
    id: 'h1',
    name: 'Highlight',
    kind: 'highlight',
    sources: ['regions'],
    runOn: 'hover',
    targets: ['categories'],
    fields: { mode: 'all' },
    ...changes,
});

describe('order and triggers', () => {
    it('runs parameter, set, filter, go to sheet, highlight, URL, then by name', () => {
        const kinds: Action[] = [
            { ...highlight(), id: 'x1', name: 'A' },
            { ...filter(), id: 'x2', name: 'B' },
            { ...filter(), id: 'x3', name: 'A' },
            {
                id: 'x4',
                name: 'Z',
                kind: 'parameter',
                sources: ['regions'],
                runOn: 'select',
                parameterId: 'p',
                field: 'region',
                onClear: { mode: 'keep' },
            },
            {
                id: 'x5',
                name: 'A',
                kind: 'goToSheet',
                sources: ['regions'],
                runOn: 'select',
                target: 'categories',
            },
        ];
        expect(sortActions(kinds).map((a) => a.id)).toEqual(['x4', 'x3', 'x2', 'x5', 'x1']);
    });

    it('only runs actions whose source and trigger match', () => {
        let wb = saveAction(base(), 'dash', filter());
        wb = saveAction(wb, 'dash', filter({ id: 'f2', name: 'Other', sources: ['categories'] }));
        wb = saveAction(wb, 'dash', filter({ id: 'f3', name: 'Hover', runOn: 'hover' }));
        const outcome = runActions(select(['North']), wb);
        expect(outcome.changed).toEqual(['f1']);
        expect(outcome.label).toBe('Filter');
    });

    it('menu actions run when picked from the menu, and clear with the selection', () => {
        const wb = saveAction(base(), 'dash', filter({ runOn: 'menu' }));
        expect(runActions(select(['North']), wb).changed).toEqual([]);
        expect(menuActions(wb.dashboards[0], 'regions').map((a) => a.id)).toEqual(['f1']);
        const picked = runActions({ ...select(['North'], 'menu'), actionId: 'f1' }, wb);
        expect(picked.changed).toEqual(['f1']);
        const clearedOut = runActions(select([]), picked.workbook);
        expect(clearedOut.changed).toEqual(['f1']);
        expect(clearedOut.label).toBe('Clear Filter');
    });

    it('go to sheet and filters on another dashboard navigate', () => {
        let wb = addDashboard(base(), { id: 'other' });
        wb = saveAction(wb, 'dash', {
            id: 'g1',
            name: 'Go',
            kind: 'goToSheet',
            sources: ['regions'],
            runOn: 'select',
            target: 'categories',
        });
        expect(runActions(select(['North']), wb).navigate).toBe('categories');
        expect(runActions(select([]), wb).navigate).toBeUndefined();

        const away = saveAction(base(), 'dash', filter({ targetDashboard: 'other' }));
        const withOther = addDashboard(away, { id: 'other' });
        expect(runActions(select(['North']), withOther).navigate).toBe('other');
    });
});

describe('action order by name', () => {
    it('sorts names by code point, not by the machine locale', () => {
        // localeCompare puts "apple" before "Zürich" and "é" before "f"
        const names = ['é', 'apple', 'Zürich', 'f', 'Berlin'];
        const actions = names.map((name, i) => ({ ...filter(), id: `x${i}`, name }));
        expect(sortActions(actions).map((action) => action.name)).toEqual([
            'Berlin',
            'Zürich',
            'apple',
            'f',
            'é',
        ]);
    });
});

describe('highlight matching', () => {
    const detailFields: MarkField[] = [
        regionField,
        { field: 'category', role: 'dimension', dataType: 'string' },
        salesField,
    ];
    const detailMarks = [
        { key: ['North', 'Furniture'], values: ['North', 'Furniture', 1] },
        { key: ['North', 'Technology'], values: ['North', 'Technology', 2] },
        { key: ['South', 'Furniture'], values: ['South', 'Furniture', 3] },
    ];

    it('all fields: marks sharing the selected values', () => {
        const match = highlightMatch(highlight() as never, select(['North']))!;
        expect(highlightKeys([match], detailFields, detailMarks)).toEqual([
            ['North', 'Furniture'],
            ['North', 'Technology'],
        ]);
    });

    it('dims everything when the values are not there, nothing when the field is not', () => {
        const match = highlightMatch(highlight() as never, select(['West']))!;
        expect(highlightKeys([match], detailFields, detailMarks)).toEqual([NO_MATCH_KEY]);
        expect(
            highlightKeys(
                [match],
                [{ field: 'segment', role: 'dimension', dataType: 'string' }],
                [{ key: ['Consumer'], values: ['Consumer'] }],
            ),
        ).toBeNull();
    });

    it('selected fields only match on those fields', () => {
        const action = highlight({ fields: { mode: 'selected', fields: ['category'] } });
        const event: ActionEvent = {
            ...select([]),
            fields: detailFields,
            marks: [detailMarks[0]],
        };
        const match = highlightMatch(action as never, event)!;
        expect(match.fields.map((f) => f.field)).toEqual(['category']);
        expect(highlightKeys([match], detailFields, detailMarks)).toEqual([
            ['North', 'Furniture'],
            ['South', 'Furniture'],
        ]);
    });

    it('a date part that can not be read as the action part leaves the target alone', () => {
        const action = highlight({ fields: { mode: 'dates', part: 'month' } });
        const quarters: MarkField = {
            field: 'order_date',
            date: { mode: 'part', part: 'quarter' },
            role: 'dimension',
            dataType: 'date',
        };
        const event: ActionEvent = {
            ...select([]),
            fields: [quarters],
            marks: [{ key: [2], values: [2] }],
        };
        const match = highlightMatch(action as never, event)!;
        const daily: MarkField = { field: 'order_date', role: 'dimension', dataType: 'date' };
        expect(
            highlightKeys([match], [daily], [{ key: ['2023-04-01'], values: ['2023-04-01'] }]),
        ).toBeNull();
    });

    it('dates and times match on a date part across different cuts', () => {
        const action = highlight({ fields: { mode: 'dates', part: 'month' } });
        const monthly: MarkField = {
            field: 'order_date',
            date: { mode: 'trunc', level: 'month' },
            role: 'dimension',
            dataType: 'date',
        };
        const event: ActionEvent = {
            ...select([]),
            fields: [monthly],
            marks: [{ key: ['2023-03-01'], values: ['2023-03-01'] }],
        };
        const match = highlightMatch(action as never, event)!;
        const byMonthPart: MarkField = {
            field: 'order_date',
            date: { mode: 'part', part: 'month' },
            role: 'dimension',
            dataType: 'date',
        };
        const daily: MarkField = { field: 'order_date', role: 'dimension', dataType: 'date' };
        expect(
            highlightKeys(
                [match],
                [byMonthPart],
                [
                    { key: [2], values: [2] },
                    { key: [3], values: [3] },
                ],
            ),
        ).toEqual([[3]]);
        expect(
            highlightKeys(
                [match],
                [daily],
                [
                    { key: ['2024-03-15'], values: ['2024-03-15'] },
                    { key: ['2023-04-01'], values: ['2023-04-01'] },
                ],
            ),
        ).toEqual([['2024-03-15']]);
    });
});

describe('selections behind action filters', () => {
    it('reads the source selection back from the filters, through a field mapping', () => {
        const wb = saveAction(
            base(),
            'dash',
            filter({
                fields: { mode: 'selected', pairs: [{ source: 'region', target: 'segment' }] },
            }),
        );
        expect(sourceSelection(wb, 'dash', 'regions')).toBeNull();
        const filtered = runActions(select(['North', 'East']), wb).workbook;
        const match = sourceSelection(filtered, 'dash', 'regions')!;
        expect(match.fields.map((f) => f.field)).toEqual(['region']);
        expect(match.tuples).toEqual([['East'], ['North']]);
        // Which source marks that is
        expect(
            highlightKeys(
                [match],
                [regionField],
                [
                    { key: ['North'], values: ['North'] },
                    { key: ['South'], values: ['South'] },
                    { key: ['East'], values: ['East'] },
                ],
            ),
        ).toEqual([['North'], ['East']]);
        // Cleared (show all): no selection
        const cleared = runActions(select([]), filtered).workbook;
        expect(sourceSelection(cleared, 'dash', 'regions')).toBeNull();
    });
});

describe('values', () => {
    it('date parts follow the compiler (Sunday weeks)', () => {
        // 2023-01-01 was a Sunday
        expect(datePartOf('2023-01-01', undefined, 'weekday')).toBe(1);
        expect(datePartOf('2023-01-07', undefined, 'week')).toBe(1);
        expect(datePartOf('2023-01-08', undefined, 'week')).toBe(2);
        expect(datePartOf('2023-08-15', undefined, 'quarter')).toBe(3);
        expect(datePartOf('2023-08-15T13:45:10', undefined, 'hour')).toBe(13);
        expect(datePartOf(5, { mode: 'part', part: 'month' }, 'month')).toBe(5);
        expect(datePartOf(5, { mode: 'part', part: 'month' }, 'year')).toBeUndefined();
    });

    it('aggregates numbers and refuses what does not fit', () => {
        expect(aggregateValues([1, 2, 3, 4], 'sum')).toBe(10);
        expect(aggregateValues([1, 2, 3, 4], 'avg')).toBe(2.5);
        expect(aggregateValues([1, 3, 2], 'median')).toBe(2);
        expect(aggregateValues(['b', 'a'], 'min')).toBe('a');
        expect(aggregateValues(['a', 'a', null], 'countd')).toBe(1);
        expect(aggregateValues(['a', 'b'], 'sum')).toBeUndefined();
        expect(aggregateValues(['a', 'b'], 'attr')).toBeUndefined();
        expect(aggregateValues([2, 4, 4, 4, 5, 5, 7, 9], 'stdevp')).toBe(2);
    });
});

describe('URL actions', () => {
    const url = (changes: Partial<Extract<Action, { kind: 'url' }>>) =>
        ({
            id: 'u1',
            name: 'Search',
            kind: 'url',
            sources: ['regions'],
            runOn: 'menu',
            template: 'https://example.com/?q=<Region>',
            target: { mode: 'newTab' },
            encodeValues: true,
            ...changes,
        }) as Extract<Action, { kind: 'url' }>;

    it('fills fields by name and encodes them', () => {
        expect(buildUrl(base(), url({}), select(['North & co']))).toBe(
            'https://example.com/?q=North%20%26%20co',
        );
    });

    it('joins several values with the delimiter, escaping it inside values', () => {
        const action = url({
            encodeValues: false,
            multipleValues: { delimiter: ',', escape: '\\' },
        });
        expect(buildUrl(base(), action, select(['North', 'A,B']))).toBe(
            'https://example.com/?q=North,A\\,B',
        );
    });

    it('fills parameters and refuses links that are not web or mail', () => {
        const wb = addParameter(base(), {
            id: 'p',
            name: 'Year',
            dataType: 'integer',
            value: 2023,
            allowed: { kind: 'all' },
        });
        expect(
            buildUrl(wb, url({ template: 'https://x.test/<Parameters.Year>' }), select(['N'])),
        ).toBe('https://x.test/2023');
        expect(buildUrl(wb, url({ template: '<Region>' }), select(['javascript:alert(1)']))).toBe(
            undefined,
        );
    });
});

describe('the runner', () => {
    function host(workbook: Workbook) {
        let current = workbook;
        const applied: { label: string; transient: boolean }[] = [];
        const highlights: HighlightState[] = [];
        const navigated: string[] = [];
        const runner = createActionRunner({
            getWorkbook: () => current,
            apply: (next, change) => {
                current = next;
                applied.push({ label: change.label, transient: change.transient });
            },
            highlight: (state) => highlights.push(state),
            navigate: (id) => navigated.push(id),
        });
        return {
            runner,
            applied,
            highlights,
            navigated,
            get workbook() {
                return current;
            },
        };
    }

    it('a selection is one undoable change; hovering is view state', () => {
        let wb = saveAction(base(), 'dash', filter());
        wb = saveAction(wb, 'dash', filter({ id: 'f2', name: 'Hover filter', runOn: 'hover' }));
        const h = host(wb);
        h.runner.run(select(['North']));
        h.runner.run(select(['North'], 'hover'));
        h.runner.run(select(['South'], 'hover'));
        // Same hover again: no change, nothing applied
        h.runner.run(select(['South'], 'hover'));
        h.runner.clear({ dashboardId: 'dash', sheetId: 'regions', kind: 'hover' });
        expect(h.applied).toEqual([
            { label: 'Filter', transient: false },
            { label: 'Hover filter', transient: true },
            { label: 'Hover filter', transient: true },
            { label: 'Clear Hover filter', transient: true },
        ]);
    });

    it('keeps highlight state per target sheet until it is cleared', () => {
        const wb = saveAction(base(), 'dash', highlight());
        const h = host(wb);
        h.runner.run(select(['North'], 'hover'));
        expect([...h.runner.highlights.keys()]).toEqual(['categories']);
        expect(h.runner.highlights.get('categories')![0].tuples).toEqual([['North']]);
        // Hovering the same mark again doesn't publish again
        h.runner.run(select(['North'], 'hover'));
        expect(h.highlights).toHaveLength(1);
        h.runner.clear({ dashboardId: 'dash', sheetId: 'regions', kind: 'hover' });
        expect(h.runner.highlights.size).toBe(0);
        expect(h.applied).toEqual([]);
    });

    it('navigates for go to sheet', () => {
        const wb = saveAction(base(), 'dash', {
            id: 'g1',
            name: 'Go',
            kind: 'goToSheet',
            sources: ['regions'],
            runOn: 'select',
            target: 'categories',
        });
        const h = host(wb);
        h.runner.run(select(['North']));
        expect(h.navigated).toEqual(['categories']);
    });
});

describe('editing actions', () => {
    it('a new filter action goes from the first sheet to the others', () => {
        const wb = base();
        const action = newAction(wb, wb.dashboards[0], 'filter');
        expect(action).toMatchObject({
            id: 'action1',
            name: 'Filter 1',
            sources: ['regions'],
            targets: ['categories'],
            runOn: 'select',
        });
        expect(actionProblem(wb, action)).toBeUndefined();
        // A parameter action needs a parameter
        expect(actionProblem(wb, newAction(wb, wb.dashboards[0], 'parameter'))).toBe(
            'Pick a parameter',
        );
    });

    it('changing an action drops the filters it wrote', () => {
        const wb = saveAction(base(), 'dash', filter());
        const filtered = runActions(select(['North']), wb).workbook;
        expect(filtered.sheets[1].filters).toHaveLength(1);
        const edited = saveAction(filtered, 'dash', filter({ name: 'Renamed' }));
        expect(edited.sheets[1].filters).toEqual([]);
        expect(edited.dashboards[0].actions[0].name).toBe('Renamed');
        // Saving it unchanged changes nothing
        expect(saveAction(edited, 'dash', filter({ name: 'Renamed' }))).toBe(edited);
    });

    it('use as filter toggles a filter action to every other sheet', () => {
        const wb = toggleUseAsFilter(base(), 'dash', 'regions', 'Sales by region');
        const action = filterFromSheetAction(wb.dashboards[0], 'regions')!;
        expect(action).toMatchObject({
            name: 'Filter from Sales by region',
            targets: ['categories'],
            onClear: 'showAll',
        });
        const off = toggleUseAsFilter(wb, 'dash', 'regions', 'Sales by region');
        expect(off.dashboards[0].actions).toEqual([]);
    });
});
