// The worked examples from docs/recon/vizql.md §5, as specs on the orders fixture.
// src/compiler (#13) turns each one into a test: spec in, SQL and pane layout out.
import type { DataSource } from '../dataSource.ts';
import { MEASURE_NAMES, MEASURE_VALUES } from '../resolve.ts';
import type { Encodings, MarkType, MarksLayer } from '../sheet.ts';
import type { Workbook } from '../workbook.ts';
import { ordersDataSource, ordersSheet, ordersWorkbook } from './orders.ts';

export interface Example {
    // Matches the example number in vizql.md §5 (ex1 ... ex13)
    id: string;
    title: string;
    // What the example shows, in shelf terms
    shelves: string;
    workbook: Workbook;
}

// One Marks card with empty list encodings unless given
function marks(markType: MarkType, encodings: Partial<Encodings> = {}, id = 'l1'): MarksLayer {
    return { id, markType, encodings: { label: [], detail: [], tooltip: [], ...encodings } };
}

const barChart: Example = {
    id: 'ex1',
    title: 'Bar chart',
    shelves: 'Columns Category · Rows SUM(Sales)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Bar chart', {
            columns: [{ id: 'p1', field: 'category' }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
        }),
    ]),
};

const textTable: Example = {
    id: 'ex2',
    title: 'Text table',
    shelves: 'Rows Region · Columns YEAR(Order Date) discrete · Label SUM(Sales)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Text table', {
            rows: [{ id: 'p1', field: 'region' }],
            columns: [{ id: 'p2', field: 'order_date', date: { mode: 'part', part: 'year' } }],
            layers: [marks('auto', { label: [{ id: 'p3', field: 'sales', aggregation: 'sum' }] })],
        }),
    ]),
};

const nesting: Example = {
    id: 'ex3',
    title: 'Nesting',
    shelves: 'Rows Category, Sub-Category · Columns SUM(Profit)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Nesting', {
            rows: [
                { id: 'p1', field: 'category' },
                { id: 'p2', field: 'sub_category' },
            ],
            columns: [{ id: 'p3', field: 'profit', aggregation: 'sum' }],
        }),
    ]),
};

const crossWithEmpty: Example = {
    id: 'ex4',
    title: 'Cross with Show Empty Columns',
    shelves: 'Columns YEAR(Order Date), Region (Show Empty Columns) · Rows SUM(Sales)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Cross', {
            columns: [
                { id: 'p1', field: 'order_date', date: { mode: 'part', part: 'year' } },
                { id: 'p2', field: 'region' },
            ],
            rows: [{ id: 'p3', field: 'sales', aggregation: 'sum' }],
            options: {
                showEmptyRows: false,
                showEmptyColumns: true,
                stack: 'auto',
                aggregateMeasures: true,
            },
        }),
    ]),
};

const concatenation: Example = {
    id: 'ex5',
    title: 'Concatenated measures',
    shelves: 'Columns MONTH(Order Date) continuous · Rows SUM(Sales), SUM(Profit)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Concatenation', {
            columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } }],
            rows: [
                { id: 'p2', field: 'sales', aggregation: 'sum' },
                { id: 'p3', field: 'profit', aggregation: 'sum' },
            ],
        }),
    ]),
};

const scatterWithDetail: Example = {
    id: 'ex6',
    title: 'Scatter plot with Detail',
    shelves: 'Columns SUM(Sales) · Rows SUM(Profit) · Detail Customer Name',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Scatter', {
            columns: [{ id: 'p1', field: 'sales', aggregation: 'sum' }],
            rows: [{ id: 'p2', field: 'profit', aggregation: 'sum' }],
            layers: [marks('auto', { detail: [{ id: 'p3', field: 'customer_name' }] })],
        }),
    ]),
};

const smallMultiples: Example = {
    id: 'ex7',
    title: 'Small multiples',
    shelves: 'Columns Region, SUM(Sales) · Rows Segment, Category',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Small multiples', {
            columns: [
                { id: 'p1', field: 'region' },
                { id: 'p2', field: 'sales', aggregation: 'sum' },
            ],
            rows: [
                { id: 'p3', field: 'segment' },
                { id: 'p4', field: 'category' },
            ],
        }),
    ]),
};

const stackedBar: Example = {
    id: 'ex8',
    title: 'Stacked bar via Color',
    shelves: 'Columns Category · Rows SUM(Sales) · Color Segment',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Stacked bar', {
            columns: [{ id: 'p1', field: 'category' }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            layers: [marks('auto', { color: { id: 'p3', field: 'segment' } })],
        }),
    ]),
};

const filtersAndPages: Example = {
    id: 'ex9',
    title: 'Filters, measure filter and Pages',
    shelves:
        "Columns MONTH(Order Date) discrete · Rows SUM(Sales) · Filters Region = 'West', SUM(Sales) >= 1000 · Pages YEAR(Order Date)",
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Filters and pages', {
            columns: [{ id: 'p1', field: 'order_date', date: { mode: 'part', part: 'month' } }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            pages: [{ id: 'p3', field: 'order_date', date: { mode: 'part', part: 'year' } }],
            filters: [
                {
                    id: 'f1',
                    field: 'region',
                    stage: 'dimension',
                    condition: { kind: 'list', values: ['West'], exclude: false },
                },
                {
                    id: 'f2',
                    field: 'sales',
                    stage: 'measure',
                    aggregation: 'sum',
                    condition: { kind: 'range', min: 1000, includeNull: false },
                },
            ],
        }),
    ]),
};

const heatMap: Example = {
    id: 'ex10',
    title: 'Heat map',
    shelves: 'Rows Sub-Category · Columns Region · Color SUM(Profit) · Mark Square',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Heat map', {
            rows: [{ id: 'p1', field: 'sub_category' }],
            columns: [{ id: 'p2', field: 'region' }],
            layers: [marks('square', { color: { id: 'p3', field: 'profit', aggregation: 'sum' } })],
        }),
    ]),
};

const dualAxis: Example = {
    id: 'ex11',
    title: 'Dual axis',
    shelves:
        'Columns MONTH(Order Date) continuous · Rows SUM(Sales) bar, SUM(Profit) line, dual axis',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Dual axis', {
            columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } }],
            rows: [
                { id: 'p2', field: 'sales', aggregation: 'sum' },
                {
                    id: 'p3',
                    field: 'profit',
                    aggregation: 'sum',
                    dualAxis: { synchronized: false },
                },
            ],
            // The first card is the "All" card (Sales uses it); Profit has its own
            layers: [marks('bar'), { ...marks('line', {}, 'l2'), pillId: 'p3' }],
        }),
    ]),
};

// Ex 12 needs a bin field: Sales (bin) with size 100
const ordersWithSalesBin: DataSource = {
    ...ordersDataSource,
    fields: [
        ...ordersDataSource.fields,
        {
            id: 'sales_bin',
            name: 'Sales (bin)',
            source: 'bin',
            of: 'sales',
            size: 100,
            dataType: 'float',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        },
    ],
};

const histogram: Example = {
    id: 'ex12',
    title: 'Histogram',
    shelves: 'Columns Sales (bin, size 100) · Rows CNT(Sales)',
    workbook: ordersWorkbook(
        [
            ordersSheet('sheet1', 'Histogram', {
                columns: [{ id: 'p1', field: 'sales_bin' }],
                rows: [{ id: 'p2', field: 'sales', aggregation: 'count' }],
            }),
        ],
        ordersWithSalesBin,
    ),
};

const measureNamesValues: Example = {
    id: 'ex13',
    title: 'Measure Names / Measure Values',
    shelves: 'Rows Region · Columns Measure Names · Label Measure Values (Sales, Profit, Quantity)',
    workbook: ordersWorkbook([
        ordersSheet('sheet1', 'Measure values', {
            rows: [{ id: 'p1', field: 'region' }],
            columns: [{ id: 'p2', field: MEASURE_NAMES }],
            measureValues: [
                { id: 'p4', field: 'sales', aggregation: 'sum' },
                { id: 'p5', field: 'profit', aggregation: 'sum' },
                { id: 'p6', field: 'quantity', aggregation: 'sum' },
            ],
            layers: [marks('auto', { label: [{ id: 'p3', field: MEASURE_VALUES }] })],
        }),
    ]),
};

export const chartExamples: Example[] = [
    barChart,
    textTable,
    nesting,
    crossWithEmpty,
    concatenation,
    scatterWithDetail,
    smallMultiples,
    stackedBar,
    filtersAndPages,
    heatMap,
    dualAxis,
    histogram,
    measureNamesValues,
];
