import { blankWorkbook, expectValid, sheetOf } from '../testing.ts';
import type { Workbook } from '../workbook.ts';
import {
    addDataSourceFilter,
    addFilter,
    removeDataSourceFilter,
    removeFilter,
    setFilterCondition,
    setFilterStage,
} from './filters.ts';
import { addDashboard } from './dashboards.ts';

function withFilters(): Workbook {
    let wb = addFilter(blankWorkbook(), 'sheet1', {
        field: 'region',
        stage: 'dimension',
        condition: { kind: 'list', values: ['West'], exclude: false },
    });
    wb = addFilter(wb, 'sheet1', {
        field: 'sales',
        stage: 'measure',
        aggregation: 'sum',
        condition: { kind: 'range', min: 1000, includeNull: false },
    });
    return wb;
}

describe('addFilter', () => {
    it('adds filters with new ids', () => {
        const wb = withFilters();
        expect(sheetOf(wb).filters.map((f) => f.id)).toEqual(['f1', 'f2']);
        expectValid(wb);
    });

    it('refuses unknown fields and taken ids', () => {
        const filter = {
            field: 'nope',
            stage: 'dimension',
            condition: { kind: 'special', keep: 'null' },
        } as const;
        expect(() => addFilter(blankWorkbook(), 'sheet1', filter)).toThrow('Unknown field');
        expect(() =>
            addFilter(withFilters(), 'sheet1', { ...filter, field: 'city', id: 'f1' }),
        ).toThrow('already used');
    });
});

describe('removeFilter', () => {
    it('removes the filter and its filter cards', () => {
        let wb = addDashboard(withFilters(), { id: 'dashboard1' });
        wb = {
            ...wb,
            dashboards: [
                {
                    ...wb.dashboards[0],
                    root: {
                        id: 'n1',
                        type: 'container',
                        direction: 'vertical',
                        distributeEvenly: false,
                        children: [
                            {
                                id: 'n2',
                                type: 'item',
                                item: {
                                    kind: 'sheet',
                                    sheetId: 'sheet1',
                                    fit: 'entire',
                                    showTitle: true,
                                },
                            },
                            {
                                id: 'n3',
                                type: 'item',
                                item: {
                                    kind: 'filterCard',
                                    sheetId: 'sheet1',
                                    filterId: 'f1',
                                    display: 'multiList',
                                    values: 'all',
                                    showApply: false,
                                },
                            },
                        ],
                    },
                },
            ],
        };
        expectValid(wb);

        const after = removeFilter(wb, 'sheet1', 'f1');
        expect(sheetOf(after).filters.map((f) => f.id)).toEqual(['f2']);
        const root = after.dashboards[0].root;
        expect(root.type === 'container' && root.children.map((c) => c.id)).toEqual(['n2']);
        expectValid(after);
        expect(() => removeFilter(after, 'sheet1', 'f1')).toThrow('Unknown filter');
    });
});

describe('setFilterStage', () => {
    it('adds a dimension filter to context and back', () => {
        let wb = setFilterStage(withFilters(), 'sheet1', 'f1', 'context');
        expect(sheetOf(wb).filters[0].stage).toBe('context');
        expect(setFilterStage(wb, 'sheet1', 'f1', 'context')).toBe(wb);
        wb = setFilterStage(wb, 'sheet1', 'f1', 'dimension');
        expect(sheetOf(wb).filters[0].stage).toBe('dimension');
    });

    it('refuses the measure stage without an aggregation', () => {
        expect(() => setFilterStage(withFilters(), 'sheet1', 'f1', 'measure')).toThrow(
            'needs an aggregation',
        );
        expect(() => setFilterStage(withFilters(), 'sheet1', 'nope', 'context')).toThrow(
            'Unknown filter',
        );
    });
});

describe('setFilterCondition', () => {
    it('replaces the condition', () => {
        const condition = {
            kind: 'wildcard',
            mode: 'startsWith',
            pattern: 'W',
            exclude: false,
        } as const;
        const wb = setFilterCondition(withFilters(), 'sheet1', 'f1', condition);
        expect(sheetOf(wb).filters[0].condition).toEqual(condition);
        expect(setFilterCondition(wb, 'sheet1', 'f1', { ...condition })).toBe(wb);
    });
});

describe('addDataSourceFilter and removeDataSourceFilter', () => {
    it('adds to the extract or the data source list and removes from either', () => {
        let wb = addDataSourceFilter(blankWorkbook(), 'orders', 'extract', {
            field: 'region',
            condition: { kind: 'list', values: ['South'], exclude: true },
        });
        wb = addDataSourceFilter(wb, 'orders', 'dataSource', {
            field: 'order_date',
            date: { mode: 'exact' },
            condition: { kind: 'range', min: '2024-01-01', includeNull: false },
        });
        const [dataSource] = wb.dataSources;
        expect(dataSource.extractFilters.map((f) => f.id)).toEqual(['dsf1']);
        expect(dataSource.dataSourceFilters.map((f) => f.id)).toEqual(['dsf2']);
        expectValid(wb);

        wb = removeDataSourceFilter(wb, 'orders', 'dsf1');
        wb = removeDataSourceFilter(wb, 'orders', 'dsf2');
        expect(wb.dataSources[0].extractFilters).toEqual([]);
        expect(wb.dataSources[0].dataSourceFilters).toEqual([]);
        expect(() => removeDataSourceFilter(wb, 'orders', 'dsf1')).toThrow(
            'Unknown data source filter',
        );
    });
});
