// @vitest-environment node
// Every filter variant in src/spec/filters.ts, compiled and run in DuckDB on
// fixtures/orders.csv, checked against the same filter written out in plain JS over the rows.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { DataSource, Filter, FilterCondition, Parameter, Scalar } from '../../spec/index.ts';
import { openOrders } from '../duckdbTesting.ts';
import { compileOk } from '../testing.ts';
import type { CompileOptions, Row } from '../types.ts';

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders');
});

afterAll(() => db?.close());

const lineKey = (orderId: Scalar, product: Scalar) => `${orderId}|${product}`;

// The order lines a sheet with these filters shows: one mark per order id and product
function keptLines(
    filters: Filter[],
    options: CompileOptions = {},
    dataSource: DataSource = ordersDataSource,
): string[] {
    const sheet = ordersSheet('sheet1', 'Lines', {
        rows: [
            { id: 'p1', field: 'order_id' },
            { id: 'p2', field: 'product' },
        ],
        filters,
    });
    const compiled = compileOk(sheet, dataSource, options);
    return db
        .run(compiled.sql ?? '')
        .map((row) => lineKey(row.d0, row.d1))
        .sort();
}

function expectedLines(keep: (row: Row) => boolean): string[] {
    const keys = orders.filter(keep).map((row) => lineKey(row.order_id, row.product));
    return [...new Set(keys)].sort();
}

const filter = (
    field: string,
    condition: FilterCondition,
    extra: Partial<Filter> = {},
): Filter => ({ id: 'f1', field, stage: 'dimension', condition, ...extra });

const parameter = (id: string, dataType: Parameter['dataType'], value: Scalar): Parameter => ({
    id,
    name: id,
    dataType,
    value,
    allowed: { kind: 'all' },
});

const text = (value: Scalar) => (value === null ? null : String(value));
const date = (row: Row, column = 'order_date') => String(row[column] ?? '');

it('order id and product name every line, so lines can be compared one to one', () => {
    expect(expectedLines(() => true)).toHaveLength(orders.length);
});

describe('list', () => {
    it('keeps the listed members', () => {
        expect(
            keptLines([
                filter('region', { kind: 'list', values: ['West', 'East'], exclude: false }),
            ]),
        ).toEqual(expectedLines((row) => row.region === 'West' || row.region === 'East'));
    });

    it('keeps null when null is in the list', () => {
        const kept = keptLines([
            filter('segment', { kind: 'list', values: [null], exclude: false }),
        ]);
        expect(kept).toEqual(expectedLines((row) => row.segment === null));
        expect(kept).toHaveLength(1);
    });

    it('exclude keeps null unless null is excluded too', () => {
        expect(
            keptLines([filter('segment', { kind: 'list', values: ['Consumer'], exclude: true })]),
        ).toEqual(expectedLines((row) => row.segment !== 'Consumer'));
        expect(
            keptLines([
                filter('segment', { kind: 'list', values: ['Consumer', null], exclude: true }),
            ]),
        ).toEqual(expectedLines((row) => row.segment !== 'Consumer' && row.segment !== null));
    });

    it('an empty list keeps nothing, an empty exclude list keeps everything', () => {
        expect(keptLines([filter('region', { kind: 'list', values: [], exclude: false })])).toEqual(
            [],
        );
        expect(
            keptLines([filter('region', { kind: 'list', values: [], exclude: true })]),
        ).toHaveLength(orders.length);
    });

    it('matches date parts and truncated dates', () => {
        expect(
            keptLines([
                filter(
                    'order_date',
                    { kind: 'list', values: [2023], exclude: false },
                    {
                        date: { mode: 'part', part: 'year' },
                    },
                ),
            ]),
        ).toEqual(expectedLines((row) => date(row).startsWith('2023')));
        expect(
            keptLines([
                filter(
                    'order_date',
                    { kind: 'list', values: [1], exclude: false },
                    {
                        date: { mode: 'part', part: 'quarter' },
                    },
                ),
            ]),
        ).toEqual(expectedLines((row) => ['01', '02', '03'].includes(date(row).slice(5, 7))));
        expect(
            keptLines([
                filter(
                    'order_date',
                    { kind: 'list', values: ['2024-02-01'], exclude: false },
                    {
                        date: { mode: 'trunc', level: 'month' },
                    },
                ),
            ]),
        ).toEqual(expectedLines((row) => date(row).startsWith('2024-02')));
    });
});

describe('range', () => {
    it('is inclusive on both ends', () => {
        expect(
            keptLines([
                filter('sales', { kind: 'range', min: 24.5, max: 389, includeNull: false }),
            ]),
        ).toEqual(expectedLines((row) => Number(row.sales) >= 24.5 && Number(row.sales) <= 389));
    });

    it('at least, at most, and nulls only when asked for', () => {
        const profit = (row: Row) => row.profit as number | null;
        expect(
            keptLines([filter('profit', { kind: 'range', min: 0, includeNull: false })]),
        ).toEqual(expectedLines((row) => profit(row) !== null && (profit(row) as number) >= 0));
        expect(keptLines([filter('profit', { kind: 'range', max: 0, includeNull: true })])).toEqual(
            expectedLines((row) => profit(row) === null || (profit(row) as number) <= 0),
        );
        expect(keptLines([filter('profit', { kind: 'range', includeNull: false })])).toEqual(
            expectedLines((row) => profit(row) !== null),
        );
    });

    it('works on dates and takes a bound from a parameter', () => {
        const options = { parameters: [parameter('start', 'date', '2024-01-01')] };
        expect(
            keptLines(
                [
                    filter('order_date', {
                        kind: 'range',
                        min: { parameter: 'start' },
                        max: '2024-02-29',
                        includeNull: false,
                    }),
                ],
                options,
            ),
        ).toEqual(expectedLines((row) => date(row) >= '2024-01-01' && date(row) <= '2024-02-29'));
    });
});

describe('special', () => {
    it('keeps only null or only non-null values', () => {
        expect(keptLines([filter('city', { kind: 'special', keep: 'null' })])).toEqual(
            expectedLines((row) => row.city === null),
        );
        expect(keptLines([filter('city', { kind: 'special', keep: 'nonNull' })])).toEqual(
            expectedLines((row) => row.city !== null),
        );
    });
});

describe('wildcard', () => {
    const product = (row: Row) => String(row.product).toLowerCase();
    const wildcard = (
        mode: Extract<FilterCondition, { kind: 'wildcard' }>['mode'],
        pattern: string,
        exclude = false,
    ) => [filter('product', { kind: 'wildcard', mode, pattern, exclude })];

    it('matches without caring about case', () => {
        expect(keptLines(wildcard('contains', 'DESK'))).toEqual(
            expectedLines((row) => product(row).includes('desk')),
        );
        expect(keptLines(wildcard('startsWith', 'n'))).toEqual(
            expectedLines((row) => product(row).startsWith('n')),
        );
        expect(keptLines(wildcard('endsWith', ' X'))).toEqual(
            expectedLines((row) => product(row).endsWith(' x')),
        );
        expect(keptLines(wildcard('exact', 'nova phone x'))).toEqual(
            expectedLines((row) => product(row) === 'nova phone x'),
        );
    });

    it('exclude inverts it, and an empty pattern keeps everything', () => {
        expect(keptLines(wildcard('contains', 'desk', true))).toEqual(
            expectedLines((row) => !product(row).includes('desk')),
        );
        expect(keptLines(wildcard('contains', ''))).toHaveLength(orders.length);
    });

    it('treats %, _ and quotes in the pattern as plain text', () => {
        expect(keptLines(wildcard('contains', '%'))).toEqual([]);
        expect(keptLines(wildcard('contains', '_'))).toEqual([]);
        expect(keptLines(wildcard('contains', '27" 4k'))).toEqual(
            expectedLines((row) => product(row).includes('27" 4k')),
        );
        expect(keptLines(wildcard('contains', "it's"))).toEqual([]);
    });

    it('matches the text of a non-text field', () => {
        expect(
            keptLines([
                filter('order_date', {
                    kind: 'wildcard',
                    mode: 'startsWith',
                    pattern: '2024-02',
                    exclude: false,
                }),
            ]),
        ).toEqual(expectedLines((row) => date(row).startsWith('2024-02')));
    });
});

describe('relative date', () => {
    const relative = (
        unit: Extract<FilterCondition, { kind: 'relativeDate' }>['unit'],
        mode: Extract<FilterCondition, { kind: 'relativeDate' }>['mode'],
        n?: number,
        extra: Partial<Extract<FilterCondition, { kind: 'relativeDate' }>> = {},
    ) => [
        filter('order_date', {
            kind: 'relativeDate',
            unit,
            mode,
            ...(n ? { n } : {}),
            includeNull: false,
            ...extra,
        }),
    ];
    const now = { now: '2024-03-15' };
    const between = (start: string, end: string) =>
        expectedLines((row) => date(row) >= start && date(row) < end);

    it('previous, this and next unit', () => {
        expect(keptLines(relative('month', 'previous'), now)).toEqual(
            between('2024-02-01', '2024-03-01'),
        );
        expect(keptLines(relative('quarter', 'this'), now)).toEqual(
            between('2024-01-01', '2024-04-01'),
        );
        expect(keptLines(relative('year', 'previous'), now)).toEqual(
            between('2023-01-01', '2024-01-01'),
        );
        expect(keptLines(relative('month', 'next'), { now: '2024-01-20' })).toEqual(
            between('2024-02-01', '2024-03-01'),
        );
    });

    it('last N and next N include the current unit', () => {
        expect(keptLines(relative('month', 'lastN', 3), now)).toEqual(
            between('2024-01-01', '2024-04-01'),
        );
        expect(keptLines(relative('day', 'lastN', 30), now)).toEqual(
            between('2024-02-15', '2024-03-16'),
        );
        expect(keptLines(relative('month', 'nextN', 2), { now: '2023-11-10' })).toEqual(
            between('2023-11-01', '2024-01-01'),
        );
    });

    it('to date runs up to and including the anchor day', () => {
        expect(keptLines(relative('year', 'toDate'), { now: '2024-02-29' })).toEqual(
            between('2024-01-01', '2024-03-01'),
        );
    });

    it('weeks start on the data source week start', () => {
        // 2024-03-03 is a Sunday
        const sunday = keptLines(relative('week', 'this'), { now: '2024-03-06' });
        expect(sunday).toEqual(between('2024-03-03', '2024-03-10'));
        const monday = keptLines(
            relative('week', 'this'),
            { now: '2024-03-06' },
            {
                ...ordersDataSource,
                weekStart: 'monday',
            },
        );
        expect(monday).toEqual(between('2024-03-04', '2024-03-11'));
    });

    it('takes its anchor from a parameter and can keep null dates', () => {
        const options = { parameters: [parameter('anchor', 'date', '2024-01-05')] };
        const kept = keptLines(
            [
                filter('ship_date', {
                    kind: 'relativeDate',
                    unit: 'month',
                    mode: 'this',
                    anchor: { parameter: 'anchor' },
                    includeNull: true,
                }),
            ],
            options,
        );
        expect(kept).toEqual(
            expectedLines(
                (row) =>
                    row.ship_date === null ||
                    (date(row, 'ship_date') >= '2024-01-01' &&
                        date(row, 'ship_date') < '2024-02-01'),
            ),
        );
    });
});

describe('Top N, conditions and formulas (step 4)', () => {
    // Every line of the customers that pass
    const customersOf = (names: string[]) =>
        expectedLines((row) => names.includes(String(row.customer_name)));

    it('Top N and Bottom N, N from a parameter', () => {
        const options = { parameters: [parameter('n', 'integer', 2)] };
        expect(
            keptLines(
                [
                    filter('customer_name', {
                        kind: 'topN',
                        direction: 'top',
                        n: { parameter: 'n' },
                        by: 'sales',
                        aggregation: 'sum',
                    }),
                ],
                options,
            ),
        ).toEqual(customersOf(['Jonas Müller', 'Mateo Alvarez']));
        expect(
            keptLines([
                filter('customer_name', {
                    kind: 'topN',
                    direction: 'bottom',
                    n: 2,
                    by: 'sales',
                    aggregation: 'sum',
                }),
            ]),
        ).toEqual(customersOf(['Gustavo Peña', 'Eva Lindqvist']));
    });

    it('a condition by field', () => {
        expect(
            keptLines([
                filter('customer_name', {
                    kind: 'compare',
                    by: 'profit',
                    aggregation: 'sum',
                    op: '<',
                    value: 0,
                }),
            ]),
        ).toEqual(customersOf(['Lucia Russo', 'Gustavo Peña']));
    });

    it('a condition by an aggregate formula', () => {
        expect(
            keptLines([
                filter('customer_name', { kind: 'formula', formula: 'SUM([Sales]) > 2000' }),
            ]),
        ).toEqual(customersOf(['Jonas Müller', 'Mateo Alvarez']));
    });

    it('a row-level formula filters rows', () => {
        expect(
            keptLines([
                filter('discount', {
                    kind: 'formula',
                    formula: "[Discount] > 0.1 AND [Region] = 'West' OR ISNULL([Discount])",
                }),
            ]),
        ).toEqual(
            expectedLines(
                (row) =>
                    (Number(row.discount) > 0.1 && row.region === 'West') || row.discount === null,
            ),
        );
    });

    it('a Top N in context, then a dimension filter', () => {
        const kept = keptLines([
            filter(
                'customer_name',
                { kind: 'topN', direction: 'top', n: 3, by: 'sales', aggregation: 'sum' },
                { stage: 'context' },
            ),
            filter('region', { kind: 'list', values: ['East'], exclude: false }, { id: 'f2' }),
        ]);
        expect(kept).toEqual(customersOf(['Hiro Tanaka']));
    });
});

describe('tuples (filter actions)', () => {
    const pairs = { West: 'Furniture', East: 'Technology' } as Record<string, string>;
    const tuples = (exclude: boolean): Filter[] => [
        filter('region', {
            kind: 'tuples',
            fields: [{ field: 'region' }, { field: 'category' }],
            values: Object.entries(pairs),
            exclude,
        }),
    ];

    it('keeps the exact combinations, not their cross product', () => {
        expect(keptLines(tuples(false))).toEqual(
            expectedLines((row) => pairs[String(row.region)] === row.category),
        );
        expect(keptLines(tuples(true))).toEqual(
            expectedLines((row) => pairs[String(row.region)] !== row.category),
        );
    });
});

describe('data source filters (step 2)', () => {
    it('apply to the sheet like a row filter, formulas included', () => {
        const dataSource: DataSource = {
            ...ordersDataSource,
            dataSourceFilters: [
                {
                    id: 'ds1',
                    field: 'category',
                    condition: { kind: 'formula', formula: "[Category] <> 'Technology'" },
                },
            ],
        };
        expect(keptLines([], {}, dataSource)).toEqual(
            expectedLines((row) => text(row.category) !== 'Technology'),
        );
    });
});
