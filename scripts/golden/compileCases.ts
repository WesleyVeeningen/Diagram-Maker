// The inputs of the compile goldens: every example in src/spec/examples, every case of the
// order-of-operations tests (src/compiler/filters/orderOfOperations.test.ts, same numbers
// §2.1 to §2.7), and views that use calculations, bins, groups, sets, parameters and table
// calcs. Each one is a sheet, its data source and the options compile() ran with.
import {
    examples,
    ordersDataSource,
    type DataSource,
    type Filter,
    type Parameter,
    type Pill,
    type Sheet,
} from '../../src/spec/index.ts';
import { ordersSheet } from '../../src/spec/examples/orders.ts';
import type { CompileOptions } from '../../src/compiler/index.ts';

// Relative dates need a "today". Every case that doesn't set its own gets this one.
export const NOW = '2024-12-31';

export interface CompileCase {
    name: string;
    // Where the case comes from, for people reading the golden
    from: string;
    dataSource: DataSource;
    sheet: Sheet;
    options: CompileOptions;
    // False for cases that read a table the exporter does not build
    run: boolean;
}

export function fromExamples(): CompileCase[] {
    return examples.flatMap((example) =>
        example.workbook.sheets.map((sheet) => ({
            name: `example-${example.id}-${sheet.id}`,
            from: `src/spec/examples: ${example.title}`,
            dataSource: example.workbook.dataSources.find((d) => d.id === sheet.dataSourceId)!,
            sheet,
            options: { now: NOW, parameters: example.workbook.parameters },
            run: true,
        })),
    );
}

const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});
const sum = (id: string, field: string): Pill => ({ id, field, aggregation: 'sum' });
const listFilter = (
    id: string,
    field: string,
    stage: Filter['stage'],
    values: string[],
    exclude = false,
): Filter => ({ id, field, stage, condition: { kind: 'list', values, exclude } });

// --- orderOfOperations.test.ts ---------------------------------------------------------

export function orderOfOperations(): CompileCase[] {
    const cases: CompileCase[] = [];
    const add = (
        name: string,
        parts: Partial<Sheet>,
        options: CompileOptions = {},
        dataSource: DataSource = ordersDataSource,
        run = true,
    ) =>
        cases.push({
            name: `oop-${name}`,
            from: 'src/compiler/filters/orderOfOperations.test.ts',
            dataSource,
            sheet: ordersSheet('sheet1', 'Order', parts),
            options: { now: NOW, ...options },
            run,
        });

    // §2.1 Top N runs before a dimension filter
    const top3: Filter = {
        id: 'f1',
        field: 'customer_name',
        stage: 'dimension',
        condition: { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
    };
    const customers = { rows: [dim('p1', 'customer_name')], columns: [sum('p2', 'sales')] };
    add('2-1-top-n-then-region', {
        ...customers,
        filters: [top3, listFilter('f2', 'region', 'dimension', ['East'])],
    });
    add('2-1-top-n-in-context', {
        ...customers,
        filters: [top3, listFilter('f2', 'region', 'context', ['East'])],
    });

    // §2.2 step 4 ignores dimension filters unless they are in context
    const regionsOver1000: Filter = {
        id: 'f1',
        field: 'region',
        stage: 'dimension',
        condition: { kind: 'compare', by: 'sales', aggregation: 'sum', op: '>=', value: 1000 },
    };
    const regions = { rows: [dim('p1', 'region')], columns: [sum('p2', 'sales')] };
    add('2-2-condition-sees-every-category', {
        ...regions,
        filters: [regionsOver1000, listFilter('f2', 'category', 'dimension', ['Furniture'])],
    });
    add('2-2-condition-in-context', {
        ...regions,
        filters: [regionsOver1000, listFilter('f2', 'category', 'context', ['Furniture'])],
    });

    // §2.3 percent of total: dimension filter vs table calc filter
    const categories = { rows: [dim('p1', 'category')], columns: [sum('p2', 'sales')] };
    add('2-3-dimension-filter', {
        ...categories,
        filters: [listFilter('f1', 'category', 'dimension', ['Technology'], true)],
    });
    add('2-3-table-calc-filter', {
        ...categories,
        filters: [listFilter('f1', 'category', 'tableCalc', ['Technology'], true)],
    });
    add('2-3-real-percent-of-total', {
        rows: categories.rows,
        columns: [
            {
                ...sum('p2', 'sales'),
                tableCalc: { quick: { type: 'percentOfTotal' }, compute: { using: 'tableDown' } },
            },
        ],
        filters: [listFilter('f1', 'category', 'tableCalc', ['Technology'], true)],
    });

    // §2.4 running total and a date filter
    const months = {
        columns: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'month' } })],
        rows: [sum('p2', 'sales')],
    };
    const last6Months = {
        kind: 'relativeDate' as const,
        unit: 'month' as const,
        mode: 'lastN' as const,
        n: 6,
        includeNull: false,
    };
    add('2-4-date-filter-step-5', {
        ...months,
        filters: [{ id: 'f1', field: 'order_date', stage: 'dimension', condition: last6Months }],
    });
    const dateTableCalcFilter: Filter = {
        id: 'f1',
        field: 'order_date',
        date: { mode: 'trunc', level: 'month' },
        stage: 'tableCalc',
        condition: last6Months,
    };
    add('2-4-date-filter-step-9', { ...months, filters: [dateTableCalcFilter] });
    add('2-4-real-running-total', {
        ...months,
        rows: [
            {
                ...sum('p2', 'sales'),
                tableCalc: {
                    quick: { type: 'runningTotal', aggregation: 'sum' },
                    compute: { using: 'tableAcross' },
                },
            },
        ],
        filters: [dateTableCalcFilter],
    });

    // §2.5 a measure filter runs before grand totals
    add('2-5-measure-filter-before-totals', {
        ...customers,
        filters: [
            {
                id: 'f1',
                field: 'profit',
                stage: 'measure',
                aggregation: 'sum',
                condition: { kind: 'formula', formula: 'SUM([Profit]) > 0' },
            },
        ],
    });
    add('2-5-table-calc-filter-keeps-totals', {
        ...customers,
        filters: [
            {
                id: 'f1',
                field: 'profit',
                stage: 'tableCalc',
                aggregation: 'sum',
                condition: { kind: 'range', min: 0, includeNull: false },
            },
        ],
    });
    add('2-5-region-category-measure-filter', {
        rows: [dim('p1', 'region'), dim('p2', 'category')],
        columns: [sum('p3', 'sales')],
        filters: [
            {
                id: 'f1',
                field: 'profit',
                stage: 'measure',
                aggregation: 'sum',
                condition: { kind: 'formula', formula: 'SUM([Profit]) > 0' },
            },
        ],
    });

    // §2.6 reference lines average the bars that are left
    const salesRange = (stage: Filter['stage']): Filter => ({
        id: 'f1',
        field: 'sales',
        stage,
        aggregation: 'sum',
        condition: { kind: 'range', min: 1000, includeNull: false },
    });
    add('2-6-measure-filter-bars', { ...customers, filters: [salesRange('measure')] });
    add('2-6-table-calc-filter-bars', { ...customers, filters: [salesRange('tableCalc')] });

    // §2.7 data source filter vs extract filter
    const westOnly = {
        id: 'ds1',
        field: 'region',
        condition: { kind: 'list' as const, values: ['West'], exclude: false },
    };
    add(
        '2-7-data-source-filter',
        regions,
        {},
        { ...ordersDataSource, dataSourceFilters: [westOnly] },
    );
    add('2-7-no-data-source-filter', regions);
    // The extract is a table the exporter does not build: compile only
    add(
        '2-7-extract-filter',
        regions,
        { source: 'extract_orders' },
        { ...ordersDataSource, extractFilters: [westOnly] },
        false,
    );
    return cases;
}

// --- Views with calculations, parameters and table calcs -------------------------------

const calcDataSource: DataSource = {
    ...ordersDataSource,
    fields: [
        ...ordersDataSource.fields,
        {
            id: 'margin',
            name: 'Margin',
            source: 'calc',
            formula: 'SUM([Profit]) / SUM([Sales])',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        },
        {
            id: 'customer_sales',
            name: 'Customer Sales',
            source: 'calc',
            formula: '{FIXED [Customer Name] : SUM([Sales])}',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        },
        {
            id: 'region_share',
            name: 'Region Share',
            source: 'calc',
            formula: '{EXCLUDE [Category] : SUM([Sales])}',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        },
        {
            id: 'size',
            name: 'Size',
            source: 'calc',
            formula: 'IF [Sales] > 100 THEN "big" ELSEIF [Sales] > 20 THEN "mid" ELSE "small" END',
            dataType: 'string',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'count',
        },
        {
            id: 'scaled',
            name: 'Scaled',
            source: 'calc',
            formula: '[Sales] * [Parameters].[Scale]',
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        },
        {
            id: 'week_day',
            name: 'Week Day',
            source: 'calc',
            formula: 'DATEPART("weekday", [Order Date])',
            dataType: 'integer',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'count',
        },
        {
            id: 'sales_bin',
            name: 'Sales (bin)',
            source: 'bin',
            of: 'sales',
            size: { parameter: 'bin_size' },
            dataType: 'float',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'count',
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
        },
        {
            id: 'top_customers',
            name: 'Top customers',
            source: 'set',
            of: 'customer_name',
            definition: { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
            dataType: 'boolean',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'count',
        },
    ],
};

const calcParameters: Parameter[] = [
    { id: 'scale', name: 'Scale', dataType: 'float', value: 2.5, allowed: { kind: 'all' } },
    { id: 'bin_size', name: 'Bin size', dataType: 'integer', value: 100, allowed: { kind: 'all' } },
    {
        id: 'min_sales',
        name: 'Minimum sales',
        dataType: 'float',
        value: 500,
        allowed: { kind: 'all' },
    },
];

export function viewsWithCalcs(): CompileCase[] {
    const cases: CompileCase[] = [];
    const add = (name: string, parts: Partial<Sheet>, extra: CompileOptions = {}) =>
        cases.push({
            name: `view-${name}`,
            from: 'exporter: views with calculations, parameters and table calcs',
            dataSource: calcDataSource,
            sheet: ordersSheet('sheet1', name, parts),
            options: { now: NOW, parameters: calcParameters, ...extra },
            run: true,
        });
    const months = dim('p1', 'order_date', {
        date: { mode: 'trunc', level: 'month' },
        kind: 'continuous',
    });
    const calc = (id: string, type: NonNullable<Pill['tableCalc']>['quick']): Pill => ({
        ...sum(id, 'sales'),
        tableCalc: { quick: type, compute: { using: 'tableAcross' } },
    });

    add('aggregate-calc', {
        rows: [dim('p1', 'region')],
        columns: [{ id: 'p2', field: 'margin', aggregation: 'agg' }],
    });
    add('fixed-lod', {
        rows: [dim('p1', 'customer_name')],
        columns: [{ id: 'p2', field: 'customer_sales', aggregation: 'min' }, sum('p3', 'sales')],
    });
    add('exclude-lod', {
        rows: [dim('p1', 'region'), dim('p2', 'category')],
        columns: [{ id: 'p3', field: 'region_share', aggregation: 'min' }],
    });
    add('row-level-calc', { rows: [dim('p1', 'size')], columns: [sum('p2', 'sales')] });
    add('parameter-calc', {
        rows: [dim('p1', 'region')],
        columns: [{ id: 'p2', field: 'scaled', aggregation: 'sum' }],
    });
    add('week-day-calc', { rows: [dim('p1', 'week_day')], columns: [sum('p2', 'sales')] });
    add('week-start-monday', {
        rows: [dim('p1', 'order_date', { date: { mode: 'trunc', level: 'week' } })],
        columns: [sum('p2', 'sales')],
    });
    cases.push({
        ...cases[cases.length - 1],
        name: 'view-week-start-monday-source',
        dataSource: { ...calcDataSource, weekStart: 'monday' },
    });
    add('bin', {
        rows: [dim('p1', 'sales_bin')],
        columns: [{ id: 'p2', field: 'order_id', aggregation: 'count' }],
    });
    add('group', { rows: [dim('p1', 'region_group')], columns: [sum('p2', 'sales')] });
    add('set', { rows: [dim('p1', 'top_customers')], columns: [sum('p2', 'sales')] });
    add('running-total', {
        columns: [months],
        rows: [calc('p2', { type: 'runningTotal', aggregation: 'sum' })],
    });
    add('percent-of-total', {
        rows: [dim('p1', 'region')],
        columns: [calc('p2', { type: 'percentOfTotal' })],
    });
    add('rank', {
        rows: [dim('p1', 'customer_name')],
        columns: [calc('p2', { type: 'rank', direction: 'desc', variant: 'competition' })],
    });
    add('moving-average', {
        columns: [months],
        rows: [
            calc('p2', {
                type: 'movingCalc',
                aggregation: 'avg',
                previous: 2,
                next: 0,
                includeCurrent: true,
            }),
        ],
    });
    add('difference', {
        columns: [months],
        rows: [calc('p2', { type: 'difference', relativeTo: 'previous' })],
    });
    add('percent-difference', {
        columns: [months],
        rows: [calc('p2', { type: 'percentDifference', relativeTo: 'first' })],
    });
    add('percentile', {
        rows: [dim('p1', 'region')],
        columns: [calc('p2', { type: 'percentile', direction: 'asc' })],
    });
    add('top-n-parameter-filter', {
        rows: [dim('p1', 'customer_name')],
        columns: [sum('p2', 'sales')],
        filters: [
            {
                id: 'f1',
                field: 'customer_name',
                stage: 'dimension',
                condition: {
                    kind: 'topN',
                    direction: 'top',
                    n: 4,
                    by: 'sales',
                    aggregation: 'sum',
                },
            },
        ],
    });
    add('range-parameter-filter', {
        rows: [dim('p1', 'customer_name')],
        columns: [sum('p2', 'sales')],
        filters: [
            {
                id: 'f1',
                field: 'sales',
                stage: 'measure',
                aggregation: 'sum',
                condition: { kind: 'range', min: { parameter: 'min_sales' }, includeNull: false },
            },
        ],
    });
    add('wildcard-filter', {
        rows: [dim('p1', 'product')],
        columns: [sum('p2', 'sales')],
        filters: [
            {
                id: 'f1',
                field: 'product',
                stage: 'dimension',
                condition: { kind: 'wildcard', mode: 'contains', pattern: 'Desk', exclude: false },
            },
        ],
    });
    add(
        'relative-date-now',
        {
            columns: [months],
            rows: [sum('p2', 'sales')],
            filters: [
                {
                    id: 'f1',
                    field: 'order_date',
                    stage: 'dimension',
                    condition: {
                        kind: 'relativeDate',
                        unit: 'month',
                        mode: 'previous',
                        includeNull: false,
                    },
                },
            ],
        },
        { now: '2024-03-15T10:30:00' },
    );
    add('grand-totals', {
        rows: [dim('p1', 'region'), dim('p2', 'category')],
        columns: [sum('p3', 'sales')],
        totals: {
            rowGrandTotals: true,
            columnGrandTotals: true,
            rowGrandTotalsAt: 'left',
            columnGrandTotalsAt: 'top',
            using: 'automatic',
        },
    });
    add('subtotals', {
        rows: [dim('p1', 'region', { subtotals: true }), dim('p2', 'category')],
        columns: [sum('p3', 'sales')],
    });
    add('pages', {
        rows: [dim('p1', 'region')],
        columns: [sum('p2', 'sales')],
        pages: [dim('p3', 'segment')],
    });
    add('sorted-by-field', {
        rows: [
            dim('p1', 'region', {
                sort: { by: 'field', field: 'profit', aggregation: 'sum', direction: 'desc' },
            }),
        ],
        columns: [sum('p2', 'sales')],
    });
    add('manual-sort-hidden', {
        rows: [
            dim('p1', 'region', {
                sort: { by: 'manual', values: ['West', 'East'] },
                hiddenValues: ['North'],
            }),
        ],
        columns: [sum('p2', 'sales')],
    });
    add('compile-error-unknown-field', {
        rows: [dim('p1', 'nope')],
        columns: [sum('p2', 'sales')],
    });
    return cases;
}
