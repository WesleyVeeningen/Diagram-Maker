// Hand-made workbooks for fixtures/spec/valid. Between them they use every property and
// every union branch of workbook.schema.json (the coverage test checks that). They are
// written for coverage, not to be sensible charts, but each one passes validate() with no
// errors so every view in them compiles.
import {
    ordersDataSource,
    type Action,
    type Dashboard,
    type DataSource,
    type Field,
    type Filter,
    type Parameter,
    type Pill,
    type Sheet,
    type Story,
    type Workbook,
} from '../../src/spec/index.ts';
import { emptySheet } from '../../src/spec/helpers/workbook.ts';

const base = (parts: Partial<Workbook> & Pick<Workbook, 'dataSources' | 'sheets'>): Workbook => ({
    version: 1,
    parameters: [],
    dashboards: [],
    order: [...parts.sheets.map((s) => s.id), ...(parts.dashboards ?? []).map((d) => d.id)],
    ...parts,
});

// ---------------------------------------------------------------------------------------
// everything-data: a data source that uses every field, filter, transform and connection
// ---------------------------------------------------------------------------------------

const extraFields: Field[] = [
    {
        id: 'margin',
        name: 'Margin',
        source: 'calc',
        formula: 'SUM([Profit]) / SUM([Sales])',
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'agg',
        format: '.1%',
        description: 'Profit as a share of sales',
        hidden: false,
        geoRole: 'latitude',
        aliases: { '0': 'zero' },
    },
    {
        id: 'region_group',
        name: 'Region (group)',
        source: 'group',
        of: 'region',
        groups: [
            { label: 'Coasts', members: ['East', 'West'] },
            { label: 'Inland', members: ['North', 'South'] },
        ],
        includeOther: true,
        dataType: 'string',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
        hidden: true,
        aliases: { Coasts: 'Both coasts' },
        format: '@',
        description: 'Regions in two groups',
        geoRole: 'state',
    },
    {
        id: 'sales_bin',
        name: 'Sales (bin)',
        source: 'bin',
        of: 'sales',
        size: 50,
        dataType: 'float',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
        description: 'Sales in steps of 50',
        hidden: true,
        geoRole: 'longitude',
        aliases: { '0': 'zero', '50': 'fifty' },
        format: ',.0f',
    },
    {
        id: 'quantity_bin',
        name: 'Quantity (bin)',
        source: 'bin',
        of: 'quantity',
        size: { parameter: 'bin_size' },
        dataType: 'integer',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
    {
        id: 'top_customers',
        name: 'Top customers',
        source: 'set',
        of: 'customer_name',
        definition: {
            kind: 'topN',
            direction: 'top',
            n: { parameter: 'top_n' },
            by: 'sales',
            aggregation: 'sum',
        },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
    {
        id: 'bottom_customers',
        name: 'Bottom customers',
        source: 'set',
        of: 'customer_name',
        definition: { kind: 'topN', direction: 'bottom', n: 2, by: 'profit', aggregation: 'sum' },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
    {
        id: 'big_customers',
        name: 'Big customers',
        source: 'set',
        of: 'customer_name',
        definition: {
            kind: 'condition',
            condition: { kind: 'compare', by: 'sales', aggregation: 'sum', op: '>=', value: 1000 },
        },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
    {
        id: 'formula_customers',
        name: 'Profitable customers',
        source: 'set',
        of: 'customer_name',
        definition: {
            kind: 'condition',
            condition: { kind: 'formula', formula: 'SUM([Profit]) > 0' },
        },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
    {
        id: 'picked_customers',
        name: 'Picked customers',
        source: 'set',
        of: 'customer_name',
        definition: { kind: 'fixed', members: ['Hiro Tanaka', 'Jonas Müller'] },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
        hidden: false,
        geoRole: 'country',
        aliases: { true: 'In', false: 'Out' },
        format: '@',
        description: 'Hand-picked customers',
    },
    {
        id: 'either_customers',
        name: 'Either set',
        source: 'set',
        of: 'customer_name',
        definition: {
            kind: 'combined',
            left: 'big_customers',
            right: 'picked_customers',
            op: 'union',
        },
        dataType: 'boolean',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    },
];

export const dataSourceEverything: DataSource = {
    ...ordersDataSource,
    connection: { kind: 'file', fileName: 'orders.csv', format: 'csv', embedded: true },
    extractFilters: [
        {
            id: 'xf1',
            field: 'region',
            condition: { kind: 'list', values: ['East', 'West'], exclude: false },
        },
        {
            id: 'xf2',
            field: 'order_date',
            date: { mode: 'trunc', level: 'year' },
            condition: { kind: 'range', min: '2023-01-01', max: '2024-12-31', includeNull: false },
        },
        { id: 'xf3', field: 'ship_date', condition: { kind: 'special', keep: 'nonNull' } },
    ],
    dataSourceFilters: [
        {
            id: 'sf1',
            field: 'product',
            condition: { kind: 'wildcard', mode: 'contains', pattern: 'Desk', exclude: true },
        },
        {
            id: 'sf2',
            field: 'order_date',
            date: { mode: 'exact' },
            condition: {
                kind: 'relativeDate',
                unit: 'year',
                mode: 'lastN',
                n: 5,
                anchor: '2025-01-01',
                includeNull: true,
            },
        },
        {
            id: 'sf3',
            field: 'sales',
            condition: { kind: 'range', min: { parameter: 'min_sales' }, includeNull: true },
        },
        {
            id: 'sf4',
            field: 'sales',
            condition: { kind: 'range', max: { parameter: 'min_sales' }, includeNull: true },
        },
        {
            id: 'sf5',
            field: 'order_date',
            condition: {
                kind: 'relativeDate',
                unit: 'month',
                mode: 'this',
                anchor: { parameter: 'anchor_date' },
                includeNull: false,
            },
        },
        {
            id: 'sf6',
            field: 'sales',
            condition: { kind: 'formula', formula: '[Sales] > 0' },
        },
        {
            id: 'sf7',
            field: 'sales',
            condition: { kind: 'range', min: 0, max: 100000, includeNull: false },
        },
    ],
    transforms: [
        {
            kind: 'pivot',
            columns: ['sales', 'profit'],
            namesColumn: 'measure',
            valuesColumn: 'amount',
        },
        {
            kind: 'split',
            column: 'product',
            separator: ' ',
            keep: { mode: 'all' },
            into: ['product_word'],
        },
        {
            kind: 'split',
            column: 'city',
            separator: ',',
            keep: { mode: 'first', count: 1 },
            into: ['city_first'],
        },
        {
            kind: 'split',
            column: 'state',
            separator: '-',
            keep: { mode: 'last', count: 2 },
            into: ['state_last'],
        },
    ],
    fields: [
        ...ordersDataSource.fields.map((field): Field => {
            if (field.id !== 'segment' || field.source !== 'column') return field;
            return {
                ...field,
                hidden: true,
                geoRole: 'city',
                aliases: { Consumer: 'People' },
                format: '@',
                description: 'Customer segment',
                table: 'orders',
            };
        }),
        ...extraFields,
    ],
    hierarchies: [{ id: 'geo', name: 'Geography', levels: ['region', 'state', 'city'] }],
    weekStart: 'monday',
};

const parameters: Parameter[] = [
    { id: 'bin_size', name: 'Bin size', dataType: 'integer', value: 5, allowed: { kind: 'all' } },
    {
        id: 'top_n',
        name: 'Top N',
        dataType: 'integer',
        value: 3,
        allowed: { kind: 'range', min: 1, max: 10, step: 1 },
        format: '0',
    },
    {
        id: 'min_sales',
        name: 'Minimum sales',
        dataType: 'float',
        value: 10.5,
        allowed: { kind: 'range', min: 0 },
    },
    {
        id: 'anchor_date',
        name: 'Anchor date',
        dataType: 'date',
        value: '2024-06-01',
        allowed: { kind: 'range', min: '2023-01-01', max: '2024-12-31' },
        onOpen: { dataSourceId: 'orders', field: 'order_date', aggregation: 'max' },
    },
    {
        id: 'pick_region',
        name: 'Region',
        dataType: 'string',
        value: 'East',
        allowed: {
            kind: 'list',
            values: [{ value: 'East', alias: 'The east' }, { value: 'West' }],
        },
    },
    { id: 'flag', name: 'Flag', dataType: 'boolean', value: true, allowed: { kind: 'all' } },
];

const blankSheet = (id: string, name: string, parts: Partial<Sheet> = {}): Sheet => ({
    ...emptySheet(id, name, 'orders'),
    ...parts,
});

export const everythingData: Workbook = base({
    dataSources: [dataSourceEverything],
    parameters,
    sheets: [
        blankSheet('sheet1', 'Margin by region group', {
            rows: [{ id: 'p1', field: 'region_group' }],
            columns: [{ id: 'p2', field: 'margin', aggregation: 'agg' }],
        }),
    ],
});

// A server data source and a second source, with nothing else in them
export const everythingServer: Workbook = base({
    dataSources: [
        {
            ...ordersDataSource,
            id: 'warehouse',
            name: 'Warehouse',
            connection: {
                kind: 'server',
                server: 'warehouse',
                database: 'sales',
                table: 'public.orders',
                mode: 'live',
            },
        },
        {
            ...ordersDataSource,
            id: 'extract',
            name: 'Extract',
            connection: {
                kind: 'server',
                server: 'warehouse',
                database: 'sales',
                table: 'public.orders',
                mode: 'extract',
            },
        },
    ],
    sheets: [
        {
            ...emptySheet('sheet1', 'Warehouse sales', 'warehouse'),
            rows: [{ id: 'p1', field: 'region' }],
            columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
        },
    ],
});

// ---------------------------------------------------------------------------------------
// everything-sheet: pills, sorts, table calcs, filters, marks, totals and analytics
// ---------------------------------------------------------------------------------------

const sum = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    aggregation: 'sum',
    ...extra,
});
const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});

const quickCalcs: Pill['tableCalc'][] = [
    {
        quick: { type: 'runningTotal', aggregation: 'avg' },
        compute: { using: 'tableAcross' },
    },
    {
        quick: { type: 'difference', relativeTo: 'previous' },
        compute: { using: 'tableDown' },
    },
    {
        quick: { type: 'percentDifference', relativeTo: 'first' },
        compute: { using: 'paneAcross' },
    },
    { quick: { type: 'percentOfTotal' }, compute: { using: 'cell' } },
    {
        quick: { type: 'rank', direction: 'desc', variant: 'dense' },
        compute: { using: 'tableAcrossThenDown' },
    },
    {
        quick: { type: 'percentile', direction: 'asc' },
        compute: { using: 'paneDown' },
    },
    {
        quick: {
            type: 'movingCalc',
            aggregation: 'max',
            previous: 2,
            next: 1,
            includeCurrent: true,
        },
        compute: {
            using: 'specific',
            fields: [{ field: 'order_date', date: { mode: 'trunc', level: 'month' } }],
            atLevel: { field: 'region' },
            restartEvery: { field: 'region' },
            sort: { field: 'sales', aggregation: 'sum', direction: 'desc' },
        },
        nested: {
            p_nested: { using: 'tableDownThenAcross' },
            p_nested2: { using: 'paneDownThenAcross' },
            p_nested3: { using: 'paneAcrossThenDown' },
        },
    },
];

const filters: Filter[] = [
    {
        id: 'f1',
        field: 'region',
        stage: 'context',
        condition: { kind: 'list', values: ['East', 'North', 'South', 'West'], exclude: false },
    },
    {
        id: 'f2',
        field: 'sales',
        stage: 'measure',
        aggregation: 'sum',
        condition: {
            kind: 'range',
            min: { parameter: 'min_sales' },
            max: 5000,
            includeNull: false,
        },
    },
    {
        id: 'f3',
        field: 'order_date',
        date: { mode: 'trunc', level: 'month' },
        stage: 'dimension',
        condition: {
            kind: 'relativeDate',
            unit: 'month',
            mode: 'nextN',
            n: 3,
            anchor: { parameter: 'anchor_date' },
            includeNull: true,
        },
    },
    {
        id: 'f4',
        field: 'customer_name',
        stage: 'dimension',
        condition: { kind: 'wildcard', mode: 'startsWith', pattern: 'H', exclude: false },
    },
    {
        id: 'f5',
        field: 'ship_date',
        stage: 'dimension',
        condition: { kind: 'special', keep: 'null' },
    },
    {
        id: 'f6',
        field: 'customer_name',
        stage: 'dimension',
        condition: {
            kind: 'topN',
            direction: 'bottom',
            n: { parameter: 'top_n' },
            by: 'profit',
            aggregation: 'sum',
        },
    },
    {
        id: 'f7',
        field: 'customer_name',
        stage: 'dimension',
        condition: { kind: 'compare', by: 'sales', aggregation: 'avg', op: '<>', value: 0 },
    },
    {
        id: 'f8',
        field: 'customer_name',
        stage: 'dimension',
        condition: {
            kind: 'compare',
            by: 'sales',
            aggregation: 'sum',
            op: '>',
            value: { parameter: 'min_sales' },
        },
    },
    {
        id: 'f9',
        field: 'sales',
        stage: 'measure',
        aggregation: 'sum',
        condition: { kind: 'formula', formula: 'SUM([Sales]) > 0' },
    },
    {
        id: 'f10',
        field: 'region',
        stage: 'tableCalc',
        aggregation: 'sum',
        tableCalc: { quick: { type: 'percentOfTotal' }, compute: { using: 'tableDown' } },
        condition: { kind: 'list', values: ['East'], exclude: true },
    },
    {
        id: 'f11',
        field: 'region',
        stage: 'dimension',
        origin: { actionId: 'a_filter' },
        condition: {
            kind: 'tuples',
            fields: [
                { field: 'region' },
                { field: 'order_date', date: { mode: 'part', part: 'year' } },
            ],
            values: [
                ['East', 2023],
                ['West', 2024],
            ],
            exclude: false,
        },
    },
    {
        id: 'f12',
        field: 'quantity',
        stage: 'dimension',
        condition: { kind: 'range', min: 1, includeNull: false },
    },
    {
        id: 'f13',
        field: 'order_date',
        stage: 'dimension',
        condition: { kind: 'range', min: '2023-01-01', max: '2023-12-31', includeNull: false },
    },
    {
        id: 'f14',
        field: 'order_date',
        stage: 'dimension',
        condition: { kind: 'relativeDate', unit: 'week', mode: 'previous', includeNull: false },
    },
    {
        id: 'f16',
        field: 'sales',
        stage: 'dimension',
        condition: { kind: 'range', max: { parameter: 'min_sales' }, includeNull: false },
    },
    {
        id: 'f17',
        field: 'customer_name',
        stage: 'dimension',
        condition: { kind: 'topN', direction: 'top', n: 5, by: 'sales', aggregation: 'sum' },
    },
    {
        id: 'f18',
        field: 'order_date',
        stage: 'dimension',
        condition: {
            kind: 'relativeDate',
            unit: 'year',
            mode: 'this',
            anchor: '2024-01-01',
            includeNull: false,
        },
    },
    {
        id: 'f15',
        field: 'order_date',
        stage: 'dimension',
        condition: { kind: 'relativeDate', unit: 'day', mode: 'toDate', includeNull: false },
    },
];

const sheetPills: Sheet = blankSheet('sheet1', 'Pills and calcs', {
    columns: [
        dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' }, kind: 'continuous' }),
        dim('p2', 'region', {
            role: 'dimension',
            kind: 'discrete',
            sort: { by: 'alphabetic', direction: 'desc' },
            hiddenValues: ['South'],
            subtotals: true,
        }),
        dim('p3', 'category', { sort: { by: 'dataSource' } }),
        dim('p4', 'segment', { sort: { by: 'manual', values: ['Consumer', 'Corporate'] } }),
        dim('p5', 'state', {
            sort: { by: 'field', field: 'sales', aggregation: 'sum', direction: 'asc' },
        }),
        dim('p6', 'city', {
            sort: { by: 'nested', field: 'profit', aggregation: 'avg', direction: 'desc' },
        }),
        dim('p7', 'ship_date', { date: { mode: 'part', part: 'weekday' } }),
        dim('p8', 'order_id', { date: undefined }),
    ],
    rows: [
        sum('p9', 'sales'),
        sum('p10', 'profit', {
            role: 'measure',
            kind: 'continuous',
            dualAxis: { synchronized: true },
        }),
        ...quickCalcs.map((tableCalc, i) => sum(`p${11 + i}`, 'quantity', { tableCalc })),
    ],
    pages: [dim('p20', 'sub_category', { date: undefined })],
    measureValues: [sum('p21', 'discount', { aggregation: 'avg' })],
    filters,
    layers: [
        {
            id: 'l1',
            markType: 'bar',
            encodings: {
                color: dim('p30', 'region'),
                size: sum('p31', 'quantity'),
                label: [sum('p32', 'sales')],
                detail: [dim('p33', 'customer_name')],
                tooltip: [sum('p34', 'profit')],
            },
        },
        {
            id: 'l2',
            pillId: 'p10',
            markType: 'line',
            encodings: {
                shape: dim('p35', 'segment'),
                path: dim('p36', 'order_date', { date: { mode: 'exact' } }),
                angle: sum('p37', 'discount'),
                label: [],
                detail: [],
                tooltip: [],
            },
        },
    ],
    options: {
        showEmptyRows: true,
        showEmptyColumns: true,
        stack: 'off',
        aggregateMeasures: false,
    },
    totals: {
        rowGrandTotals: true,
        columnGrandTotals: true,
        rowGrandTotalsAt: 'left',
        columnGrandTotalsAt: 'top',
        using: 'avg',
    },
});

const analyticsSheet: Sheet = blankSheet('sheet2', 'Analytics', {
    columns: [
        dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' }, kind: 'continuous' }),
    ],
    rows: [sum('p2', 'sales')],
    analytics: [
        {
            kind: 'referenceLine',
            id: 'a1',
            scope: 'table',
            axisPillId: 'p2',
            value: { source: 'constant', value: 1000 },
            label: { mode: 'custom', text: 'Target' },
            confidence: 0.95,
        },
        {
            kind: 'referenceLine',
            id: 'a2',
            scope: 'pane',
            axisPillId: 'p2',
            value: { source: 'parameter', parameter: 'min_sales' },
            label: { mode: 'none' },
        },
        {
            kind: 'referenceLine',
            id: 'a3',
            scope: 'cell',
            axisPillId: 'p2',
            value: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'median' },
            label: { mode: 'value' },
        },
        {
            kind: 'referenceBand',
            id: 'a4',
            scope: 'table',
            axisPillId: 'p2',
            from: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'min' },
            to: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'max' },
            label: { mode: 'computation' },
        },
        {
            kind: 'referenceBand',
            id: 'a4b',
            scope: 'pane',
            axisPillId: 'p2',
            from: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'total' },
            to: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'sum' },
            label: { mode: 'none' },
        },
        {
            kind: 'referenceBand',
            id: 'a4c',
            scope: 'pane',
            axisPillId: 'p2',
            from: { source: 'constant', value: 1 },
            to: { source: 'parameter', parameter: 'min_sales' },
            label: { mode: 'value' },
        },
        {
            kind: 'referenceBand',
            id: 'a4d',
            scope: 'pane',
            axisPillId: 'p2',
            from: { source: 'constant', value: 1 },
            to: { source: 'constant', value: 2 },
            label: { mode: 'custom', text: 'Band' },
        },
        {
            kind: 'referenceLine',
            id: 'a3b',
            scope: 'cell',
            axisPillId: 'p2',
            value: { source: 'constant', value: 3 },
            label: { mode: 'computation' },
        },
        {
            kind: 'distributionBand',
            id: 'a5',
            scope: 'pane',
            axisPillId: 'p2',
            distribution: {
                type: 'percentages',
                values: [60, 80],
                of: { source: 'measure', field: 'sales', aggregation: 'sum', computation: 'avg' },
            },
            symmetric: true,
            label: { mode: 'none' },
        },
        {
            kind: 'distributionBand',
            id: 'a6',
            scope: 'pane',
            axisPillId: 'p2',
            distribution: { type: 'percentiles', values: [25, 75] },
            symmetric: false,
            label: { mode: 'value' },
        },
        {
            kind: 'distributionBand',
            id: 'a7',
            scope: 'pane',
            axisPillId: 'p2',
            distribution: { type: 'quantiles', tiles: 4 },
            symmetric: false,
            label: { mode: 'computation' },
        },
        {
            kind: 'distributionBand',
            id: 'a8',
            scope: 'pane',
            axisPillId: 'p2',
            distribution: { type: 'stdDev', factors: [-1, 1], sample: true },
            symmetric: true,
            label: { mode: 'custom', text: 'Spread' },
        },
        {
            kind: 'boxPlot',
            id: 'a9',
            scope: 'table',
            axisPillId: 'p2',
            whiskers: 'extent',
            hideUnderlyingMarks: true,
        },
        {
            kind: 'trendLine',
            id: 'a10',
            model: { type: 'polynomial', degree: 3 },
            perColor: true,
            confidenceBands: true,
            forceZeroIntercept: true,
        },
        {
            kind: 'trendLine',
            id: 'a11',
            model: { type: 'exponential' },
            perColor: false,
            confidenceBands: false,
            forceZeroIntercept: false,
        },
        {
            kind: 'forecast',
            id: 'a12',
            length: { mode: 'exact', periods: 6 },
            model: { mode: 'custom', trend: 'additive', season: 'multiplicative' },
            ignoreLast: 1,
            fillMissingWithZero: true,
            predictionInterval: 0.9,
        },
        {
            kind: 'forecast',
            id: 'a13',
            length: { mode: 'until', date: '2025-12-01' },
            model: { mode: 'autoNoSeason' },
            ignoreLast: 0,
            fillMissingWithZero: false,
            predictionInterval: null,
        },
        {
            kind: 'forecast',
            id: 'a15',
            length: { mode: 'auto' },
            model: { mode: 'auto' },
            ignoreLast: 0,
            fillMissingWithZero: false,
            predictionInterval: 0.99,
        },
        {
            kind: 'forecast',
            id: 'a14',
            length: { mode: 'auto' },
            model: { mode: 'auto' },
            ignoreLast: 0,
            fillMissingWithZero: false,
            predictionInterval: 0.95,
        },
    ],
});

const clusterSheet: Sheet = blankSheet('sheet3', 'Clusters', {
    columns: [sum('p1', 'sales')],
    rows: [sum('p2', 'profit')],
    layers: [
        {
            id: 'l1',
            markType: 'circle',
            encodings: {
                detail: [dim('p3', 'customer_name')],
                label: [],
                tooltip: [],
            },
        },
    ],
    analytics: [
        { kind: 'cluster', id: 'a1', clusters: 3, variables: ['sales', 'profit'] },
        { kind: 'cluster', id: 'a2', clusters: 'auto', variables: ['sales'] },
    ],
});

// The sheet filter that came from a dashboard action only makes sense next to the action
const withoutOrigin: Sheet = {
    ...sheetPills,
    filters: sheetPills.filters.map((filter) => {
        const copy = { ...filter };
        delete copy.origin;
        return copy;
    }),
};

export const everythingSheet: Workbook = base({
    dataSources: [dataSourceEverything],
    parameters,
    sheets: [withoutOrigin, analyticsSheet, clusterSheet],
});

// ---------------------------------------------------------------------------------------
// everything-dashboard: items, actions, floating tiles, device layouts and a story
// ---------------------------------------------------------------------------------------

const baseAction = { sources: ['sheet1'], runOn: 'select' as const };
const actions: Action[] = [
    {
        ...baseAction,
        id: 'a_filter',
        name: 'Filter by selection',
        kind: 'filter',
        targets: ['sheet2'],
        targetDashboard: 'dash1',
        singleSelectOnly: true,
        fields: { mode: 'selected', pairs: [{ source: 'region', target: 'region' }] },
        onClear: 'showAll',
    },
    {
        ...baseAction,
        id: 'a_filter2',
        name: 'Filter all',
        kind: 'filter',
        targets: ['sheet2'],
        singleSelectOnly: false,
        fields: { mode: 'all' },
        onClear: 'excludeAll',
        runOn: 'menu',
    },
    {
        ...baseAction,
        id: 'a_filter3',
        name: 'Filter keep',
        kind: 'filter',
        targets: ['sheet3'],
        singleSelectOnly: false,
        fields: { mode: 'all' },
        onClear: 'keep',
        runOn: 'hover',
    },
    {
        ...baseAction,
        id: 'a_hl',
        name: 'Highlight selected',
        kind: 'highlight',
        targets: ['sheet2'],
        fields: { mode: 'selected', fields: ['region'] },
        runOn: 'hover',
    },
    {
        ...baseAction,
        id: 'a_hl2',
        name: 'Highlight all',
        kind: 'highlight',
        targets: ['sheet2'],
        fields: { mode: 'all' },
    },
    {
        ...baseAction,
        id: 'a_hl3',
        name: 'Highlight dates',
        kind: 'highlight',
        targets: ['sheet2'],
        fields: { mode: 'dates', part: 'month' },
    },
    {
        ...baseAction,
        id: 'a_url',
        name: 'Open URL',
        kind: 'url',
        template: 'https://example.com/?region=<region>',
        target: { mode: 'newTab' },
        encodeValues: true,
        multipleValues: { delimiter: ',', escape: '\\' },
    },
    {
        ...baseAction,
        id: 'a_url2',
        name: 'Open same tab',
        kind: 'url',
        template: 'https://example.com/',
        target: { mode: 'sameTab' },
        encodeValues: false,
    },
    {
        ...baseAction,
        id: 'a_url3',
        name: 'Open in page',
        kind: 'url',
        template: 'https://example.com/',
        target: { mode: 'webPage', itemId: 'n_web' },
        encodeValues: true,
    },
    {
        ...baseAction,
        id: 'a_param',
        name: 'Pick region',
        kind: 'parameter',
        parameterId: 'pick_region',
        field: 'region',
        aggregation: 'max',
        onClear: { mode: 'set', value: 'East' },
    },
    {
        ...baseAction,
        id: 'a_param2',
        name: 'Pick region again',
        kind: 'parameter',
        parameterId: 'pick_region',
        field: 'region',
        onClear: { mode: 'keep' },
    },
    {
        ...baseAction,
        id: 'a_set',
        name: 'Assign set',
        kind: 'set',
        setField: 'picked_customers',
        mode: 'assign',
        onClear: 'addAll',
    },
    {
        ...baseAction,
        id: 'a_set2',
        name: 'Assign set, clear',
        kind: 'set',
        setField: 'picked_customers',
        mode: 'assign',
        onClear: 'removeAll',
    },
    {
        ...baseAction,
        id: 'a_set3',
        name: 'Assign set, keep',
        kind: 'set',
        setField: 'picked_customers',
        mode: 'assign',
        onClear: 'keep',
    },
    {
        ...baseAction,
        id: 'a_go',
        name: 'Go to sheet',
        kind: 'goToSheet',
        target: 'sheet2',
    },
];

const tile = (
    id: string,
    item: Extract<Dashboard['root'], { type: 'item' }>['item'],
    size?: object,
) => ({ id, type: 'item', item, ...(size ? { size } : {}) }) as Dashboard['root'];

const dashboard: Dashboard = {
    id: 'dash1',
    name: 'Everything',
    size: { mode: 'range', minWidth: 800, minHeight: 600, maxWidth: 1600, maxHeight: 1200 },
    root: {
        id: 'n_root',
        type: 'container',
        direction: 'vertical',
        distributeEvenly: true,
        size: { mode: 'fill', weight: 1.5 },
        children: [
            {
                id: 'n_row',
                type: 'container',
                direction: 'horizontal',
                distributeEvenly: false,
                size: { mode: 'fixed', px: 400 },
                children: [
                    tile(
                        'n_sheet',
                        { kind: 'sheet', sheetId: 'sheet1', fit: 'entire', showTitle: false },
                        { mode: 'fill', weight: 2 },
                    ),
                    tile('n_sheet2', {
                        kind: 'sheet',
                        sheetId: 'sheet2',
                        fit: 'fitWidth',
                        showTitle: true,
                    }),
                    tile('n_sheet3', {
                        kind: 'sheet',
                        sheetId: 'sheet3',
                        fit: 'fitHeight',
                        showTitle: true,
                    }),
                    tile('n_sheet4', {
                        kind: 'sheet',
                        sheetId: 'sheet3',
                        fit: 'standard',
                        showTitle: true,
                    }),
                ],
            },
            tile('n_legend', {
                kind: 'legend',
                sheetId: 'sheet1',
                layerId: 'l1',
                encoding: 'color',
            }),
            tile('n_legend2', { kind: 'legend', sheetId: 'sheet1', encoding: 'size' }),
            tile('n_legend3', { kind: 'legend', sheetId: 'sheet1', encoding: 'shape' }),
            ...(
                [
                    'singleList',
                    'singleDropdown',
                    'singleSlider',
                    'multiList',
                    'multiDropdown',
                    'wildcard',
                    'range',
                    'relativeDate',
                ] as const
            ).map((display, i) =>
                tile(`n_card${i}`, {
                    kind: 'filterCard',
                    sheetId: 'sheet1',
                    filterId: 'f4',
                    display,
                    values: (['all', 'relevant', 'context'] as const)[i % 3],
                    showApply: i % 2 === 0,
                }),
            ),
            ...(['list', 'dropdown', 'slider', 'typeIn'] as const).map((display, i) =>
                tile(`n_param${i}`, { kind: 'parameterControl', parameterId: 'top_n', display }),
            ),
            tile('n_text', { kind: 'text', text: 'Héllo — wörld' }),
            tile('n_image', {
                kind: 'image',
                src: 'data:image/png;base64,AAAA',
                fit: 'fill',
                link: 'https://example.com',
            }),
            tile('n_image2', { kind: 'image', src: 'data:image/png;base64,AAAA', fit: 'fit' }),
            tile('n_image3', { kind: 'image', src: 'data:image/png;base64,AAAA', fit: 'center' }),
            tile('n_web', { kind: 'webPage', url: 'https://example.com' }),
            tile('n_blank', { kind: 'blank' }),
            tile('n_nav', { kind: 'navigation', target: 'dash1', label: 'Back' }),
        ],
    },
    floating: [
        {
            node: tile('n_float', { kind: 'text', text: 'Floating' }),
            x: 10,
            y: 20,
            width: 200,
            height: 100,
            hidden: true,
        },
        {
            node: tile('n_float2', { kind: 'blank' }),
            x: 0,
            y: 0,
            width: 50,
            height: 50,
        },
    ],
    actions,
    deviceLayouts: {
        desktop: { size: { mode: 'automatic' } },
        tablet: {
            size: { mode: 'fixed', width: 768, height: 1024 },
            root: {
                id: 'n_root',
                type: 'container',
                direction: 'horizontal',
                distributeEvenly: false,
                children: [],
            },
            floating: [],
        },
        phone: {},
    },
};

const story: Story = {
    id: 'story1',
    name: 'The story',
    showTitle: false,
    size: { mode: 'fixed', width: 1000, height: 700 },
    navigator: 'dots',
    points: [
        {
            id: 'sp1',
            target: 'sheet1',
            caption: 'First, the pills — und Ünïcode',
            state: { filters: {}, parameters: {}, highlights: {}, sets: {} },
        },
        {
            id: 'sp2',
            target: 'dash1',
            caption: '',
            state: {
                filters: {
                    sheet1: {
                        set: [
                            {
                                id: 'f1',
                                field: 'region',
                                stage: 'dimension',
                                condition: { kind: 'list', values: ['West'], exclude: false },
                            },
                        ],
                        removed: ['f4'],
                    },
                },
                parameters: { top_n: 5 },
                highlights: {
                    sheet1: [
                        {
                            fields: [
                                { field: 'region', dataType: 'string' },
                                {
                                    field: 'order_date',
                                    date: { mode: 'part', part: 'year' },
                                    dataType: 'integer',
                                },
                            ],
                            tuples: [['East', 2023]],
                            part: 'year',
                        },
                    ],
                },
                sets: {
                    orders: {
                        picked_customers: { kind: 'fixed', members: ['Hiro Tanaka'] },
                    },
                },
            },
        },
    ],
};
const story2: Story = { ...story, id: 'story2', name: 'Captions', navigator: 'captions' };
const story3: Story = { ...story, id: 'story3', name: 'Numbers', navigator: 'numbers' };
const story4: Story = {
    ...story,
    id: 'story4',
    name: 'Arrows',
    navigator: 'arrows',
    showTitle: true,
};

export const everythingDashboard: Workbook = {
    ...base({
        dataSources: [dataSourceEverything],
        parameters,
        sheets: [sheetPills, analyticsSheet, clusterSheet],
        dashboards: [dashboard],
    }),
    stories: [story, story2, story3, story4],
    order: ['sheet1', 'sheet2', 'sheet3', 'dash1', 'story1', 'story2', 'story3', 'story4'],
};

export const everything: Record<string, Workbook> = {
    'everything-data': everythingData,
    'everything-server': everythingServer,
    'everything-sheet': everythingSheet,
    'everything-dashboard': everythingDashboard,
};
