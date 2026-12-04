// @vitest-environment node
// The filter UI's rules, without React: which tabs a filter gets, how ticking a member
// changes the list, what the cards say, and the SQL behind a control's values.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import { findField, type Filter } from '../../spec/index.ts';
import { domainQuery } from './domain.ts';
import {
    defaultCondition,
    describeCondition,
    filterMode,
    filterTitle,
    keepAll,
    keepNone,
    keepOnly,
    keepsEverything,
    keptMembers,
    rangeType,
    relativePreview,
    tabOf,
    tabsFor,
    today,
    toggleMember,
    type ListCondition,
} from './model.ts';

const field = (id: string) => findField(ordersDataSource, id);

const regionFilter: Filter = {
    id: 'f1',
    field: 'region',
    stage: 'dimension',
    condition: { kind: 'list', values: [], exclude: true },
};

describe('which tabs a filter gets', () => {
    it('a text dimension: list, wildcard, condition and top', () => {
        expect(filterMode(regionFilter, field('region'))).toBe('values');
        expect(tabsFor('values', field('region'))).toEqual([
            'list',
            'wildcard',
            'condition',
            'top',
        ]);
    });

    it('a date: individual dates, relative dates, a range and special', () => {
        const filter: Filter = { ...regionFilter, field: 'order_date' };
        expect(filterMode(filter, field('order_date'))).toBe('dates');
        expect(tabsFor('dates', field('order_date'))).toEqual([
            'list',
            'relative',
            'range',
            'special',
        ]);
    });

    it('a date part is a dimension like any other', () => {
        const filter: Filter = {
            ...regionFilter,
            field: 'order_date',
            date: { mode: 'part', part: 'year' },
        };
        expect(filterMode(filter, field('order_date'))).toBe('values');
    });

    it('an aggregate: a range and special', () => {
        const filter: Filter = {
            id: 'f2',
            field: 'sales',
            stage: 'measure',
            aggregation: 'sum',
            condition: { kind: 'range', includeNull: true },
        };
        expect(filterMode(filter, field('sales'))).toBe('measure');
        expect(tabsFor('measure', field('sales'))).toEqual(['range', 'special']);
    });

    it('every condition has its tab', () => {
        expect(
            tabOf({ kind: 'topN', direction: 'top', n: 5, by: 'sales', aggregation: 'sum' }),
        ).toBe('top');
        expect(tabOf({ kind: 'formula', formula: 'SUM([Sales]) > 0' })).toBe('condition');
        expect(
            tabOf({ kind: 'relativeDate', unit: 'month', mode: 'this', includeNull: false }),
        ).toBe('relative');
    });

    it('condition and top start on the first measure', () => {
        expect(defaultCondition('top', ordersDataSource)).toMatchObject({
            kind: 'topN',
            by: ordersDataSource.fields.find((f) => f.role === 'measure' && !f.hidden)?.id,
        });
    });
});

describe('the checkbox list', () => {
    const regions = ['East', 'North', 'South', 'West'];

    it('a fresh filter keeps everything, members that turn up later too', () => {
        expect(keepsEverything(keepAll())).toBe(true);
        expect(keptMembers(keepAll(), regions)).toEqual(regions);
        expect(keptMembers(keepNone(), regions)).toEqual([]);
    });

    it('unticking from "All" builds an exclude list', () => {
        const condition = toggleMember(keepAll(), 'North');
        expect(condition).toEqual({ kind: 'list', values: ['North'], exclude: true });
        expect(keptMembers(condition, regions)).toEqual(['East', 'South', 'West']);
    });

    it('ticking from "None" builds an include list', () => {
        const condition = toggleMember(keepNone(), 'East');
        expect(condition).toEqual({ kind: 'list', values: ['East'], exclude: false });
        expect(keptMembers(toggleMember(condition, 'East'), regions)).toEqual([]);
    });

    it('"Only" keeps one member, null included', () => {
        expect(keptMembers(keepOnly(['West']), regions)).toEqual(['West']);
        expect(keptMembers(keepOnly([null]), [...regions, null])).toEqual([null]);
    });
});

describe('what the cards say', () => {
    const list = (values: ListCondition['values'], exclude: boolean): ListCondition => ({
        kind: 'list',
        values,
        exclude,
    });

    it.each([
        [list([], true), 'All'],
        [list([], false), 'None'],
        [list(['East', 'West'], false), 'East, West'],
        [list(['A', 'B', 'C', 'D', 'E'], false), 'A, B, C +2'],
        [list(['North'], true), 'All except North'],
        [{ kind: 'range', min: 100, max: 2000, includeNull: false } as const, '100 to 2,000'],
        [{ kind: 'range', min: 10, includeNull: true } as const, 'At least 10, and null'],
        [
            { kind: 'range', max: { parameter: 'cap' }, includeNull: false } as const,
            'At most [cap]',
        ],
        [
            { kind: 'wildcard', mode: 'startsWith', pattern: 'So', exclude: true } as const,
            'Not: Starts with “So”',
        ],
        [
            {
                kind: 'relativeDate',
                unit: 'month',
                mode: 'lastN',
                n: 3,
                includeNull: false,
            } as const,
            'Last 3 months',
        ],
        [
            { kind: 'relativeDate', unit: 'year', mode: 'toDate', includeNull: false } as const,
            'Year to date',
        ],
        [
            { kind: 'topN', direction: 'bottom', n: 5, by: 'sales', aggregation: 'sum' } as const,
            'Bottom 5 by SUM(Sales)',
        ],
        [
            { kind: 'compare', by: 'profit', aggregation: 'sum', op: '>=', value: 0 } as const,
            'SUM(Profit) ≥ 0',
        ],
    ])('%j reads "%s"', (condition, text) => {
        expect(describeCondition(condition, ordersDataSource)).toBe(text);
    });

    it('a date part lists plain numbers', () => {
        const years: ListCondition = { kind: 'list', values: [2023], exclude: true };
        expect(describeCondition(years, ordersDataSource)).toBe('All except 2,023');
        expect(describeCondition(years, ordersDataSource, { mode: 'part', part: 'year' })).toBe(
            'All except 2023',
        );
    });

    it('titles show the aggregation or date level', () => {
        expect(filterTitle(regionFilter, ordersDataSource)).toBe('Region');
        expect(
            filterTitle(
                { ...regionFilter, field: 'sales', stage: 'measure', aggregation: 'sum' },
                ordersDataSource,
            ),
        ).toBe('SUM(Sales)');
        expect(
            filterTitle(
                { ...regionFilter, field: 'order_date', date: { mode: 'part', part: 'year' } },
                ordersDataSource,
            ),
        ).toBe('YEAR(Order Date)');
    });
});

describe('dates', () => {
    it('the relative date preview shows the last day kept', () => {
        const lastThree = {
            kind: 'relativeDate',
            unit: 'month',
            mode: 'lastN',
            n: 3,
            includeNull: false,
        } as const;
        expect(relativePreview(lastThree, '2026-12-04', 'sunday')).toBe('2026-10-01 to 2026-12-31');
        const yesterday = {
            kind: 'relativeDate',
            unit: 'day',
            mode: 'previous',
            includeNull: false,
        } as const;
        expect(relativePreview(yesterday, '2026-12-04', 'sunday')).toBe('2026-12-03');
    });

    it('both week starts', () => {
        const thisWeek = {
            kind: 'relativeDate',
            unit: 'week',
            mode: 'this',
            includeNull: false,
        } as const;
        // 2026-12-04 is a Friday
        expect(relativePreview(thisWeek, '2026-12-04', 'sunday')).toBe('2026-11-29 to 2026-12-05');
        expect(relativePreview(thisWeek, '2026-12-04', 'monday')).toBe('2026-11-30 to 2026-12-06');
    });

    it('today is the local date', () => {
        expect(today(new Date(2026, 0, 9, 23, 30))).toBe('2026-01-09');
    });

    it('a slider over an aggregate is a number, unless MIN or MAX of a date', () => {
        expect(rangeType('float', 'sum')).toBe('number');
        expect(rangeType('date', 'countd')).toBe('number');
        expect(rangeType('date', 'max')).toBe('date');
        expect(rangeType('datetime', undefined)).toBe('datetime');
    });
});

describe('the values a control offers', () => {
    const sheet = ordersSheet('sheet1', 'Sheet 1', {
        rows: [{ id: 'p1', field: 'region' }],
        columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
        filters: [regionFilter],
    });

    it('members: distinct values after the data source filters', () => {
        const dataSource = {
            ...ordersDataSource,
            dataSourceFilters: [
                {
                    id: 'd1',
                    field: 'category',
                    condition: { kind: 'list' as const, values: ['Furniture'], exclude: false },
                },
            ],
        };
        expect(domainQuery(sheet, dataSource, regionFilter, 'members')?.sql).toBe(
            `SELECT DISTINCT "region" AS "value" FROM "dsv_orders" WHERE ("category" IN ('Furniture')) ` +
                `ORDER BY "value" ASC NULLS LAST LIMIT 1001`,
        );
    });

    it('an aggregate: the bounds of the view without this filter', () => {
        const filter: Filter = {
            id: 'f2',
            field: 'sales',
            stage: 'measure',
            aggregation: 'sum',
            condition: { kind: 'range', min: 1000, includeNull: false },
        };
        const query = domainQuery(
            { ...sheet, filters: [filter] },
            ordersDataSource,
            filter,
            'range',
        );
        expect(query?.kind).toBe('range');
        expect(query?.sql).toMatch(
            /^SELECT MIN\("m\d+"\) AS "min", MAX\("m\d+"\) AS "max" FROM \(/,
        );
        expect(query?.sql).not.toContain('HAVING');
    });

    it('a field that is gone has no values', () => {
        expect(
            domainQuery(sheet, ordersDataSource, { ...regionFilter, field: 'gone' }, 'members'),
        ).toBeUndefined();
    });
});
