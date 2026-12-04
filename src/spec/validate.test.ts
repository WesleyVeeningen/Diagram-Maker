import { examples } from './examples/index.ts';
import { MEASURE_VALUES } from './resolve.ts';
import type { Sheet } from './sheet.ts';
import { blankWorkbook, expectValid, storyWorkbook } from './testing.ts';
import { validate } from './validate.ts';
import type { Workbook } from './workbook.ts';

// Messages only, to keep the expectations short
const messages = (wb: Workbook) => validate(wb).map((d) => d.message);

function withSheet(parts: Partial<Sheet>): Workbook {
    const wb = blankWorkbook();
    return { ...wb, sheets: [{ ...wb.sheets[0], ...parts }] };
}

const dashboardWorkbook = () =>
    structuredClone(examples.find((e) => e.id === 'dashboard')!.workbook);

describe('validate', () => {
    it('finds nothing wrong with a blank workbook', () => {
        expect(validate(blankWorkbook())).toEqual([]);
    });

    describe('workbook', () => {
        it('checks duplicate ids and the tab order', () => {
            const wb = blankWorkbook();
            const broken: Workbook = {
                ...wb,
                sheets: [wb.sheets[0], wb.sheets[0]],
                order: ['sheet1', 'ghost'],
            };
            expect(messages(broken)).toEqual(
                expect.arrayContaining([
                    'Duplicate sheet, dashboard or story id "sheet1"',
                    'Tab order lists unknown "ghost"',
                ]),
            );
            expect(messages({ ...wb, order: [] })).toEqual([
                '"sheet1" is missing from the tab order',
            ]);
        });

        it('checks parameter values against their type and allowed values', () => {
            const wb: Workbook = {
                ...blankWorkbook(),
                parameters: [
                    {
                        id: 'a',
                        name: 'A',
                        dataType: 'integer',
                        value: 1.5,
                        allowed: { kind: 'all' },
                    },
                    {
                        id: 'b',
                        name: 'B',
                        dataType: 'date',
                        value: '2024-02-29',
                        allowed: { kind: 'range', max: '2024-01-01' },
                    },
                    {
                        id: 'c',
                        name: 'C',
                        dataType: 'string',
                        value: 'Tech',
                        allowed: { kind: 'list', values: [{ value: 'Region' }, { value: 3 }] },
                    },
                    {
                        id: 'd',
                        name: 'D',
                        dataType: 'float',
                        value: 0,
                        allowed: { kind: 'all' },
                        onOpen: { dataSourceId: 'orders', field: 'nope', aggregation: 'max' },
                    },
                ],
            };
            expect(messages(wb)).toEqual([
                "Value doesn't match the parameter's type integer",
                'Current value is outside the allowed range',
                "List value doesn't match type string",
                'Current value is not in the list of allowed values',
                'Unknown field "nope"',
            ]);
        });
    });

    describe('data sources', () => {
        it('checks field rules', () => {
            const wb = blankWorkbook();
            const [dataSource] = wb.dataSources;
            const fields = [
                ...dataSource.fields,
                { ...dataSource.fields[4], id: '$x', name: 'X' },
                { ...dataSource.fields[4], id: 'region2' },
                {
                    ...dataSource.fields[4],
                    id: 'region3',
                    name: 'Region 3',
                    kind: 'continuous' as const,
                },
                {
                    ...dataSource.fields[11],
                    id: 'sales2',
                    name: 'Sales 2',
                    defaultAggregation: 'agg' as const,
                },
                {
                    id: 'bin1',
                    name: 'Bin',
                    source: 'bin' as const,
                    of: 'region',
                    size: { parameter: 'nope' },
                    dataType: 'float' as const,
                    role: 'dimension' as const,
                    kind: 'discrete' as const,
                    defaultAggregation: 'countd' as const,
                },
            ];
            const broken: Workbook = {
                ...wb,
                dataSources: [
                    {
                        ...dataSource,
                        fields,
                        hierarchies: [{ id: 'h', name: 'H', levels: ['region', 'ghost'] }],
                    },
                ],
            };
            expect(messages(broken)).toEqual([
                'Field id "$x" uses the reserved "$" prefix',
                'Duplicate field name "Region"',
                "A string field can't be continuous",
                'Only a calculated field can use the AGG aggregation',
                'Only a number field can be binned',
                'Unknown parameter "nope"',
                'Unknown field "ghost"',
            ]);
        });

        it('checks sets', () => {
            const wb = dashboardWorkbook();
            wb.dataSources[0].fields.push({
                id: 'combo',
                name: 'Combo',
                source: 'set',
                of: 'region',
                definition: {
                    kind: 'combined',
                    left: 'top_customers',
                    right: 'sales',
                    op: 'union',
                },
                dataType: 'boolean',
                role: 'dimension',
                kind: 'discrete',
                defaultAggregation: 'countd',
            });
            expect(messages(wb)).toEqual([
                'Combined sets must be on the same field',
                '"sales" is not a set',
            ]);
        });
    });

    describe('sheets', () => {
        it('checks the data source and pill fields', () => {
            expect(messages(withSheet({ dataSourceId: 'nope' }))).toEqual([
                'Unknown data source "nope"',
            ]);
            expect(messages(withSheet({ rows: [{ id: 'p1', field: 'ghost' }] }))).toEqual([
                'Unknown field "ghost"',
            ]);
        });

        it('checks view rules on pills', () => {
            const wb = withSheet({
                rows: [
                    { id: 'p1', field: 'region', kind: 'continuous' },
                    { id: 'p2', field: 'region', date: { mode: 'exact' } },
                    { id: 'p3', field: 'sales', aggregation: 'agg' },
                    { id: 'p4', field: 'region', tableCalc: { compute: { using: 'cell' } } },
                    { id: 'p5', field: 'sales', sort: { by: 'alphabetic', direction: 'asc' } },
                ],
                measureValues: [{ id: 'p6', field: 'region' }],
                layers: [
                    {
                        id: 'l1',
                        markType: 'auto',
                        encodings: {
                            shape: { id: 'p7', field: 'sales' },
                            angle: { id: 'p8', field: 'region' },
                            label: [{ id: 'p9', field: MEASURE_VALUES }],
                            detail: [],
                            tooltip: [],
                        },
                    },
                ],
            });
            expect(messages(wb)).toEqual([
                "A string pill can't be continuous",
                'Field "region" is not a date, so it has no date option',
                // An exact date counts as continuous, which a string can't be either
                "A string pill can't be continuous",
                'AGG only applies to a calculation that aggregates itself',
                'Table calculations only apply to measures',
                'Only dimension pills are sorted',
                'Measure Values only holds measures',
                'Shape only takes a discrete pill',
                'Angle only takes a measure',
            ]);
        });

        it('warns when Measure Values is used but empty', () => {
            const wb = withSheet({
                layers: [
                    {
                        id: 'l1',
                        markType: 'auto',
                        encodings: {
                            label: [{ id: 'p1', field: MEASURE_VALUES }],
                            detail: [],
                            tooltip: [],
                        },
                    },
                ],
            });
            expect(validate(wb)).toEqual([
                {
                    severity: 'warning',
                    message: 'Measure Values is used but holds no measures',
                    path: ['sheets', 0, 'measureValues'],
                },
            ]);
        });

        it('checks table calc addressing against the dimensions in the view', () => {
            const wb = withSheet({
                columns: [{ id: 'p1', field: 'order_date', date: { mode: 'part', part: 'year' } }],
                rows: [
                    {
                        id: 'p2',
                        field: 'sales',
                        aggregation: 'sum',
                        tableCalc: {
                            quick: { type: 'percentOfTotal' },
                            compute: {
                                using: 'specific',
                                fields: [
                                    { field: 'order_date', date: { mode: 'part', part: 'year' } },
                                    { field: 'order_date', date: { mode: 'part', part: 'month' } },
                                ],
                                restartEvery: { field: 'region' },
                            },
                        },
                    },
                ],
            });
            expect(validate(wb).map((d) => [d.message, d.path.join('.')])).toEqual([
                [
                    '"order_date" is not a dimension in the view',
                    'sheets.0.rows.0.tableCalc.compute.fields.1',
                ],
                [
                    '"region" is not a dimension in the view',
                    'sheets.0.rows.0.tableCalc.compute.restartEvery',
                ],
            ]);
        });

        it('checks dual axis and Marks cards', () => {
            const wb = withSheet({
                rows: [
                    { id: 'p1', field: 'region', dualAxis: { synchronized: false } },
                    {
                        id: 'p2',
                        field: 'sales',
                        aggregation: 'sum',
                        dualAxis: { synchronized: false },
                    },
                ],
                layers: [
                    {
                        id: 'l1',
                        pillId: 'p2',
                        markType: 'auto',
                        encodings: { label: [], detail: [], tooltip: [] },
                    },
                    {
                        id: 'l2',
                        markType: 'auto',
                        encodings: { label: [], detail: [], tooltip: [] },
                    },
                    {
                        id: 'l3',
                        pillId: 'p1',
                        markType: 'auto',
                        encodings: { label: [], detail: [], tooltip: [] },
                    },
                ],
            });
            expect(messages(wb)).toEqual([
                'Dual axis needs a continuous pill right after another one on Rows or Columns',
                'Dual axis needs a continuous pill right after another one on Rows or Columns',
                'The first Marks card belongs to every measure',
                'Only the first Marks card can be shared',
                '"p1" is not a continuous pill on Rows or Columns',
            ]);
        });

        it('checks duplicate ids inside a sheet', () => {
            const wb = withSheet({
                rows: [{ id: 'p1', field: 'region' }],
                columns: [{ id: 'p1', field: 'city' }],
            });
            expect(messages(wb)).toEqual(['Duplicate pill id "p1"']);
        });
    });

    describe('filters', () => {
        it('checks stages, aggregations and references', () => {
            const wb = withSheet({
                filters: [
                    {
                        id: 'f1',
                        field: 'sales',
                        stage: 'measure',
                        condition: { kind: 'range', min: 1, includeNull: false },
                    },
                    {
                        id: 'f2',
                        field: 'sales',
                        stage: 'dimension',
                        aggregation: 'sum',
                        condition: { kind: 'special', keep: 'nonNull' },
                    },
                    {
                        id: 'f3',
                        field: 'sales',
                        stage: 'measure',
                        aggregation: 'sum',
                        tableCalc: {
                            quick: { type: 'percentOfTotal' },
                            compute: { using: 'tableDown' },
                        },
                        condition: {
                            kind: 'range',
                            max: { parameter: 'nope' },
                            includeNull: false,
                        },
                    },
                    {
                        id: 'f4',
                        field: 'customer_name',
                        stage: 'dimension',
                        condition: {
                            kind: 'topN',
                            direction: 'top',
                            n: 3,
                            by: 'ghost',
                            aggregation: 'sum',
                        },
                    },
                    {
                        id: 'f5',
                        field: 'region',
                        stage: 'dimension',
                        condition: {
                            kind: 'tuples',
                            fields: [{ field: 'city' }, { field: 'region' }],
                            values: [['Oslo']],
                            exclude: false,
                        },
                        origin: { actionId: 'gone' },
                    },
                    {
                        id: 'f6',
                        field: 'order_date',
                        stage: 'dimension',
                        condition: {
                            kind: 'relativeDate',
                            unit: 'month',
                            mode: 'lastN',
                            includeNull: false,
                        },
                    },
                ],
            });
            expect(messages(wb)).toEqual([
                'A measure filter needs an aggregation',
                'An aggregated filter runs at the measure stage',
                'Unknown parameter "nope"',
                'A filter with a table calc runs at the table calc stage',
                'Unknown field "ghost"',
                'Expected 2 values, got 1',
                "The first tuple field must be the filter's own field",
                'Filter comes from unknown action "gone"',
                'Last N and Next N need n',
            ]);
        });
    });

    describe('dashboards', () => {
        it('checks tiles and actions against the workbook', () => {
            const wb = dashboardWorkbook();
            const [dashboard] = wb.dashboards;
            const root = dashboard.root;
            if (root.type !== 'container') throw new Error('expected a container');
            root.children.push(
                {
                    id: 'x1',
                    type: 'item',
                    item: { kind: 'sheet', sheetId: 'ghost', fit: 'entire', showTitle: false },
                },
                {
                    id: 'x2',
                    type: 'item',
                    item: {
                        kind: 'filterCard',
                        sheetId: 'sheet1',
                        filterId: 'ghost',
                        display: 'multiList',
                        values: 'all',
                        showApply: false,
                    },
                },
                {
                    id: 'x3',
                    type: 'item',
                    item: { kind: 'parameterControl', parameterId: 'ghost', display: 'slider' },
                },
                {
                    id: 'x4',
                    type: 'item',
                    item: { kind: 'navigation', target: 'ghost', label: 'Go' },
                },
                { id: 'n3', type: 'item', item: { kind: 'blank' } },
            );
            dashboard.actions.push(
                {
                    kind: 'filter',
                    id: 'a1',
                    name: 'Broken filter',
                    sources: ['ghost'],
                    targets: ['sheet2'],
                    runOn: 'select',
                    singleSelectOnly: false,
                    targetDashboard: 'ghost',
                    fields: { mode: 'selected', pairs: [{ source: 'region', target: 'ghost' }] },
                    onClear: 'keep',
                },
                {
                    kind: 'parameter',
                    id: 'a2',
                    name: 'Param',
                    sources: ['sheet1'],
                    runOn: 'select',
                    parameterId: 'ghost',
                    field: 'region',
                    onClear: { mode: 'keep' },
                },
                {
                    kind: 'set',
                    id: 'a3',
                    name: 'Set',
                    sources: ['sheet1'],
                    runOn: 'select',
                    setField: 'region',
                    mode: 'assign',
                    onClear: 'keep',
                },
                {
                    kind: 'goToSheet',
                    id: 'a4',
                    name: 'Go',
                    sources: ['sheet1'],
                    runOn: 'menu',
                    target: 'ghost',
                },
                {
                    kind: 'url',
                    id: 'a5',
                    name: 'Url',
                    sources: ['sheet1'],
                    runOn: 'menu',
                    template: 'https://example.com/?q=<Region>',
                    target: { mode: 'webPage', itemId: 'n3' },
                    encodeValues: true,
                },
            );
            expect(messages(wb)).toEqual([
                'Duplicate layout node or action id "n3"',
                'Unknown sheet "ghost"',
                'Unknown filter "ghost" on "sheet1"',
                'Unknown parameter "ghost"',
                'Unknown sheet, dashboard or story "ghost"',
                'Unknown sheet "ghost"',
                // The only source sheet is unknown, so no source field can be found either
                'Unknown field "region"',
                'Unknown field "ghost"',
                'Unknown dashboard "ghost"',
                'Unknown parameter "ghost"',
                '"region" is not a set',
                'Unknown sheet, dashboard or story "ghost"',
                '"n3" is not a web page tile',
            ]);
        });
    });

    describe('stories', () => {
        it('accepts stories in the tab order, and go-to actions and buttons aimed at them', () => {
            const wb = storyWorkbook();
            expectValid(wb);
            const dashboard = wb.dashboards[0];
            expectValid({
                ...wb,
                dashboards: [
                    {
                        ...dashboard,
                        floating: [
                            ...dashboard.floating,
                            {
                                node: {
                                    id: 'n99',
                                    type: 'item',
                                    item: { kind: 'navigation', target: 'story1', label: 'Story' },
                                },
                                x: 0,
                                y: 0,
                                width: 100,
                                height: 30,
                            },
                        ],
                    },
                ],
            });
        });

        it('a story id shares the namespace and the tab order with sheets and dashboards', () => {
            const wb = storyWorkbook();
            const story = wb.stories![0];
            expect(messages({ ...wb, stories: [story, { ...story, id: 'sheet1' }] })).toEqual([
                'Duplicate sheet, dashboard or story id "sheet1"',
            ]);
            expect(messages({ ...wb, order: wb.order.filter((id) => id !== 'story1') })).toEqual([
                '"story1" is missing from the tab order',
                'Unknown sheet, dashboard or story "story1"',
            ]);
        });

        it('checks point ids and what each point shows', () => {
            const wb = storyWorkbook();
            const story = wb.stories![0];
            const [first, second] = story.points;
            const broken: Workbook = {
                ...wb,
                stories: [
                    {
                        ...story,
                        points: [
                            first,
                            { ...second, id: 'point1' },
                            { ...first, id: 'p3', target: 'story1' },
                            { ...first, id: 'p4', target: 'gone' },
                        ],
                    },
                ],
            };
            expect(validate(broken)).toEqual([
                {
                    severity: 'error',
                    message: 'Duplicate story point id "point1"',
                    path: ['stories', 0, 'points'],
                },
                {
                    severity: 'error',
                    message: `A story point can't show a story ("story1")`,
                    path: ['stories', 0, 'points', 2, 'target'],
                },
                {
                    severity: 'warning',
                    message: 'Story point shows "gone", which is gone',
                    path: ['stories', 0, 'points', 3, 'target'],
                },
            ]);
        });

        it('checks what a point lays over the workbook, as warnings', () => {
            const wb = storyWorkbook();
            const story = wb.stories![0];
            const [first, second] = story.points;
            const filter = first.state.filters.sheet1.set[0];
            const broken: Workbook = {
                ...wb,
                stories: [
                    {
                        ...story,
                        points: [
                            {
                                ...first,
                                state: {
                                    ...first.state,
                                    filters: {
                                        sheet1: {
                                            set: [{ ...filter, field: 'ghost' }],
                                            removed: [],
                                        },
                                        // Gone sheets are skipped when the point shows
                                        sheet9: {
                                            set: [{ ...filter, field: 'ghost' }],
                                            removed: [],
                                        },
                                    },
                                },
                            },
                            {
                                ...second,
                                state: {
                                    ...second.state,
                                    parameters: { top_n: 'ten', gone: 1 },
                                    sets: {
                                        orders: {
                                            top_customers: {
                                                kind: 'topN',
                                                direction: 'top',
                                                n: 3,
                                                by: 'ghost',
                                                aggregation: 'sum',
                                            },
                                        },
                                    },
                                },
                            },
                        ],
                    },
                ],
            };
            const state = (i: number) => ['stories', 0, 'points', i, 'state'];
            expect(validate(broken)).toEqual([
                {
                    severity: 'warning',
                    message: 'Unknown field "ghost"',
                    path: [...state(0), 'filters', 'sheet1', 'set', 0, 'field'],
                },
                {
                    severity: 'warning',
                    message: "Value doesn't match the parameter's type integer",
                    path: [...state(1), 'parameters', 'top_n'],
                },
                {
                    severity: 'warning',
                    message: 'Unknown field "ghost"',
                    path: [...state(1), 'sets', 'orders', 'top_customers', 'definition', 'by'],
                },
            ]);
        });
    });
});
