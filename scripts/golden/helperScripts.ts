// fixtures/spec/helpers: scripts of spec helper calls. Each step is a helper name and JSON
// arguments (after the workbook, which every helper takes first). The golden holds the
// workbook after each step, or the error message when the helper threw. The Mac app replays
// the calls with its own helpers and must arrive at the same workbook.
import * as spec from '../../src/spec/index.ts';
import { ordersDataSource, type Workbook } from '../../src/spec/index.ts';
import { plain } from './canonical.ts';

export interface Step {
    call: string;
    args: unknown[];
}

export interface HelperScript {
    name: string;
    description: string;
    steps: Step[];
}

const step = (call: string, ...args: unknown[]): Step => ({ call, args });

export const helperScripts: HelperScript[] = [
    {
        name: 'build-a-view',
        description: 'Drag fields onto a new sheet, change the view, then take it apart again',
        steps: [
            step('addDataSource', ordersDataSource),
            step('addSheet', { dataSourceId: 'orders', name: 'Sales' }),
            step('addFieldToShelf', 'sheet1', 'region', { shelf: 'rows' }),
            step('addFieldToShelf', 'sheet1', 'sales', { shelf: 'columns' }),
            step('addFieldToShelf', 'sheet1', 'order_date', { shelf: 'columns', index: 0 }),
            step('addFieldToShelf', 'sheet1', 'category', { shelf: 'marks', encoding: 'color' }),
            step('addFieldToShelf', 'sheet1', 'profit', { shelf: 'marks', encoding: 'label' }),
            step('setMarkType', 'sheet1', 'line'),
            step('setAggregation', 'sheet1', 'p2', 'avg'),
            step('setDateOption', 'sheet1', 'p3', { mode: 'trunc', level: 'quarter' }),
            step('toggleDiscreteContinuous', 'sheet1', 'p3'),
            step('setSort', 'sheet1', 'p1', { by: 'alphabetic', direction: 'desc' }),
            step('setSort', 'sheet1', 'p1', undefined),
            step('moveField', 'sheet1', 'p1', { shelf: 'columns', index: 0 }),
            step('swapRowsColumns', 'sheet1'),
            step('setSheetOptions', 'sheet1', { showEmptyRows: true, stack: 'on' }),
            step('setTotals', 'sheet1', { rowGrandTotals: true, using: 'avg' }),
            step('addMeasureLayer', 'sheet1', 'p2'),
            step('renameSheet', 'sheet1', 'Sales by region'),
            step('removeField', 'sheet1', 'p1'),
            step('removeSheet', 'sheet1'),
        ],
    },
    {
        name: 'errors',
        description: 'Helpers that throw: the workbook stays as it was and the message is recorded',
        steps: [
            step('addDataSource', ordersDataSource),
            step('addSheet', { dataSourceId: 'orders', id: 'sheet1' }),
            step('addSheet', { dataSourceId: 'orders', id: 'sheet1' }),
            step('addSheet', { dataSourceId: 'nope' }),
            step('addFieldToShelf', 'sheet1', 'nope', { shelf: 'rows' }),
            step('addFieldToShelf', 'sheet9', 'region', { shelf: 'rows' }),
            step('removeField', 'sheet1', 'p9'),
            step('setMarkType', 'sheet1', 'bar', 'l9'),
            step('addParameter', {
                id: 'p',
                name: 'P',
                dataType: 'integer',
                value: 1,
                allowed: { kind: 'all' },
            }),
            step('addParameter', {
                id: 'p',
                name: 'P again',
                dataType: 'integer',
                value: 2,
                allowed: { kind: 'all' },
            }),
        ],
    },
    {
        name: 'filters-and-fields',
        description:
            'Filters through their stages, data source filters, calculated fields, hierarchies',
        steps: [
            step('addDataSource', ordersDataSource),
            step('addSheet', { dataSourceId: 'orders', id: 'sheet1', name: 'Filtered' }),
            step('addFieldToShelf', 'sheet1', 'region', { shelf: 'rows' }),
            step('addFieldToShelf', 'sheet1', 'sales', { shelf: 'columns' }),
            step('addFilter', 'sheet1', {
                field: 'region',
                stage: 'dimension',
                condition: { kind: 'list', values: ['East'], exclude: false },
            }),
            step('setFilterStage', 'sheet1', 'f1', 'context'),
            step('setFilterCondition', 'sheet1', 'f1', {
                kind: 'list',
                values: ['East', 'West'],
                exclude: true,
            }),
            step('addFilter', 'sheet1', {
                field: 'sales',
                stage: 'measure',
                aggregation: 'sum',
                condition: { kind: 'range', min: 100, includeNull: false },
            }),
            step('removeFilter', 'sheet1', 'f1'),
            step('addDataSourceFilter', 'orders', 'extract', {
                field: 'region',
                condition: { kind: 'list', values: ['East'], exclude: false },
            }),
            step('addDataSourceFilter', 'orders', 'dataSource', {
                field: 'sales',
                condition: { kind: 'range', min: 0, includeNull: true },
            }),
            step('removeDataSourceFilter', 'orders', 'dsf1'),
            step('addCalculatedField', 'orders', {
                name: 'Margin',
                formula: 'SUM([Profit]) / SUM([Sales])',
                dataType: 'float',
                role: 'measure',
            }),
            step('updateCalculatedField', 'orders', 'calc1', {
                formula: 'SUM([Profit]) / SUM([Sales]) * 100',
            }),
            step('renameField', 'orders', 'calc1', 'Margin %'),
            step('setDefaultAggregation', 'orders', 'quantity', 'avg'),
            step('setFieldRole', 'orders', 'quantity', 'dimension'),
            step('addHierarchy', 'orders', {
                name: 'Geography',
                levels: ['region', 'state', 'city'],
            }),
            step('addHierarchy', 'orders', { name: 'Again', levels: ['region', 'category'] }),
        ],
    },
    {
        name: 'dashboards-and-parameters',
        description: 'Parameters, a dashboard with an action, and what removing a sheet cleans up',
        steps: [
            step('addDataSource', ordersDataSource),
            step('addSheet', { dataSourceId: 'orders', id: 'sheet1', name: 'One' }),
            step('addSheet', { dataSourceId: 'orders', id: 'sheet2', name: 'Two' }),
            step('addParameter', {
                name: 'Top N',
                dataType: 'integer',
                value: 5,
                allowed: { kind: 'range', min: 1, max: 20, step: 1 },
            }),
            step('setParameterValue', 'param1', 7),
            step('addDashboard', {
                name: 'Overview',
                size: { mode: 'fixed', width: 1000, height: 800 },
            }),
            step('addAction', 'dashboard1', {
                name: 'Filter two',
                kind: 'filter',
                sources: ['sheet1'],
                runOn: 'select',
                targets: ['sheet2'],
                singleSelectOnly: false,
                fields: { mode: 'all' },
                onClear: 'showAll',
            }),
            step('removeAction', 'dashboard1', 'action1'),
            step('addAction', 'dashboard1', {
                id: 'go',
                name: 'Go',
                kind: 'goToSheet',
                sources: ['sheet1'],
                runOn: 'menu',
                target: 'sheet2',
            }),
            step('removeSheet', 'sheet2'),
        ],
    },
];

// Run a script on an empty workbook
export function runHelperScript(script: HelperScript) {
    let workbook: Workbook = spec.createWorkbook();
    const results = script.steps.map((raw) => {
        // The args as the JSON file holds them, which is what the Mac app replays
        const { call, args } = plain(raw) as Step;
        const helper = (spec as Record<string, unknown>)[call];
        if (typeof helper !== 'function') throw new Error(`No helper ${call}`);
        try {
            workbook = (helper as (...a: unknown[]) => Workbook)(workbook, ...args);
            return { call, args, workbook: plain(workbook) };
        } catch (error) {
            // Same workbook as before; only the message is recorded
            const message = error instanceof Error ? error.message : String(error);
            return { call, args, error: message, workbook: plain(workbook) };
        }
    });
    return { description: script.description, start: plain(spec.createWorkbook()), steps: results };
}
