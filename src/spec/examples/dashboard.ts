// A full workbook close to the epic's definition of done: a calculated profit ratio, a
// color split, filters (one in context), a table calc, a parameter-driven Top N set, a
// group, a hierarchy, a reference line, and a dashboard where selecting a region on one
// sheet filters another. It uses every part of the spec at least once.
import type { DataSource } from '../dataSource.ts';
import type { Workbook } from '../workbook.ts';
import type { Example } from './charts.ts';
import { ordersDataSource, ordersSheet } from './orders.ts';

const salesDataSource: DataSource = {
    ...ordersDataSource,
    dataSourceFilters: [
        {
            id: 'dsf1',
            field: 'order_date',
            date: { mode: 'exact' },
            condition: { kind: 'range', min: '2023-01-01', includeNull: false },
        },
    ],
    fields: [
        ...ordersDataSource.fields,
        {
            id: 'profit_ratio',
            name: 'Profit Ratio',
            source: 'calc',
            formula: 'SUM([Profit]) / SUM([Sales])',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
            format: '.1%',
        },
        {
            id: 'region_group',
            name: 'Region (group)',
            source: 'group',
            of: 'region',
            groups: [{ label: 'North & East', members: ['North', 'East'] }],
            includeOther: false,
            dataType: 'string',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        },
        {
            id: 'top_customers',
            name: 'Top Customers',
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
            defaultAggregation: 'countd',
        },
    ],
    hierarchies: [{ id: 'h1', name: 'Product', levels: ['category', 'sub_category', 'product'] }],
};

const workbook: Workbook = {
    version: 1,
    dataSources: [salesDataSource],
    parameters: [
        {
            id: 'top_n',
            name: 'Top N',
            dataType: 'integer',
            value: 5,
            allowed: { kind: 'range', min: 1, max: 20, step: 1 },
        },
    ],
    sheets: [
        ordersSheet('sheet1', 'Sales by region', {
            columns: [{ id: 'p1', field: 'region' }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            filters: [
                {
                    id: 'f1',
                    field: 'segment',
                    stage: 'context',
                    condition: { kind: 'list', values: ['Consumer', 'Corporate'], exclude: false },
                },
                {
                    id: 'f2',
                    field: 'category',
                    stage: 'dimension',
                    condition: { kind: 'list', values: ['Office Supplies'], exclude: true },
                },
            ],
            layers: [
                {
                    id: 'l1',
                    markType: 'auto',
                    encodings: {
                        color: { id: 'p3', field: 'category' },
                        label: [{ id: 'p4', field: 'profit_ratio', aggregation: 'agg' }],
                        detail: [],
                        tooltip: [{ id: 'p5', field: 'profit', aggregation: 'sum' }],
                    },
                },
            ],
            analytics: [
                {
                    kind: 'referenceLine',
                    id: 'a1',
                    scope: 'table',
                    axisPillId: 'p2',
                    value: {
                        source: 'measure',
                        field: 'sales',
                        aggregation: 'sum',
                        computation: 'avg',
                    },
                    label: { mode: 'value' },
                },
            ],
        }),
        ordersSheet('sheet2', 'Monthly sales', {
            columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } }],
            rows: [
                {
                    id: 'p2',
                    field: 'sales',
                    aggregation: 'sum',
                    tableCalc: {
                        quick: { type: 'runningTotal', aggregation: 'sum' },
                        compute: { using: 'tableAcross' },
                    },
                },
            ],
            filters: [
                // Written by the filter action below after the user selected West
                {
                    id: 'f1',
                    field: 'region',
                    stage: 'dimension',
                    condition: {
                        kind: 'tuples',
                        fields: [{ field: 'region' }],
                        values: [['West']],
                        exclude: false,
                    },
                    origin: { actionId: 'action1' },
                },
            ],
            layers: [
                {
                    id: 'l1',
                    markType: 'line',
                    encodings: { label: [], detail: [], tooltip: [] },
                },
            ],
        }),
        ordersSheet('sheet3', 'Top customers', {
            rows: [
                {
                    id: 'p1',
                    field: 'customer_name',
                    sort: { by: 'field', field: 'sales', aggregation: 'sum', direction: 'desc' },
                },
            ],
            columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            filters: [
                {
                    id: 'f1',
                    field: 'customer_name',
                    stage: 'dimension',
                    condition: {
                        kind: 'topN',
                        direction: 'top',
                        n: { parameter: 'top_n' },
                        by: 'sales',
                        aggregation: 'sum',
                    },
                },
            ],
            layers: [
                {
                    id: 'l1',
                    markType: 'bar',
                    encodings: {
                        color: { id: 'p3', field: 'region_group' },
                        label: [],
                        detail: [],
                        tooltip: [],
                    },
                },
            ],
        }),
    ],
    dashboards: [
        {
            id: 'dashboard1',
            name: 'Sales overview',
            size: { mode: 'fixed', width: 1200, height: 800 },
            // The title is a tile of its own above the sheets, so it never covers one
            root: {
                id: 'n0',
                type: 'container',
                direction: 'vertical',
                distributeEvenly: false,
                children: [
                    {
                        id: 'n10',
                        type: 'item',
                        item: { kind: 'text', text: 'Sales overview' },
                        size: { mode: 'fixed', px: 48 },
                    },
                    {
                        id: 'n1',
                        type: 'container',
                        direction: 'horizontal',
                        distributeEvenly: false,
                        children: [
                            {
                                id: 'n2',
                                type: 'container',
                                direction: 'vertical',
                                distributeEvenly: true,
                                children: [
                                    {
                                        id: 'n3',
                                        type: 'item',
                                        item: {
                                            kind: 'sheet',
                                            sheetId: 'sheet1',
                                            fit: 'entire',
                                            showTitle: true,
                                        },
                                    },
                                    {
                                        id: 'n4',
                                        type: 'item',
                                        item: {
                                            kind: 'sheet',
                                            sheetId: 'sheet2',
                                            fit: 'entire',
                                            showTitle: true,
                                        },
                                    },
                                ],
                            },
                            {
                                id: 'n5',
                                type: 'container',
                                direction: 'vertical',
                                distributeEvenly: false,
                                size: { mode: 'fixed', px: 240 },
                                children: [
                                    {
                                        id: 'n6',
                                        type: 'item',
                                        item: {
                                            kind: 'legend',
                                            sheetId: 'sheet1',
                                            encoding: 'color',
                                        },
                                    },
                                    {
                                        id: 'n7',
                                        type: 'item',
                                        item: {
                                            kind: 'filterCard',
                                            sheetId: 'sheet1',
                                            filterId: 'f2',
                                            display: 'multiList',
                                            values: 'relevant',
                                            showApply: false,
                                        },
                                    },
                                    {
                                        id: 'n8',
                                        type: 'item',
                                        item: {
                                            kind: 'parameterControl',
                                            parameterId: 'top_n',
                                            display: 'slider',
                                        },
                                    },
                                    {
                                        id: 'n9',
                                        type: 'item',
                                        item: {
                                            kind: 'sheet',
                                            sheetId: 'sheet3',
                                            fit: 'fitWidth',
                                            showTitle: true,
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
            floating: [],
            actions: [
                {
                    kind: 'filter',
                    id: 'action1',
                    name: 'Filter by region',
                    sources: ['sheet1'],
                    targets: ['sheet2'],
                    runOn: 'select',
                    singleSelectOnly: false,
                    fields: { mode: 'selected', pairs: [{ source: 'region', target: 'region' }] },
                    onClear: 'showAll',
                },
                {
                    kind: 'highlight',
                    id: 'action2',
                    name: 'Highlight customers',
                    sources: ['sheet3'],
                    targets: ['sheet1'],
                    runOn: 'hover',
                    fields: { mode: 'all' },
                },
            ],
        },
    ],
    order: ['sheet1', 'sheet2', 'sheet3', 'dashboard1'],
};

export const dashboardExample: Example = {
    id: 'dashboard',
    title: 'Sales overview dashboard',
    shelves: 'Three sheets on a dashboard, a filter action from Sales by region to Monthly sales',
    workbook,
};
