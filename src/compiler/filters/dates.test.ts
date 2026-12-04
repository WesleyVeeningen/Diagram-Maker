// @vitest-environment node
// Date parts (discrete labels: every January together) vs date values (truncations: each
// month of each year), at every level, with both week starts. The query runs in DuckDB and
// is checked against the same grouping done in JS on the raw rows.
import { ordersDataSource, ordersSheet } from '../../spec/examples/orders.ts';
import type { DataSource, DatePart, DateTrunc, Field, Pill, Scalar } from '../../spec/index.ts';
import { assemble } from '../assemble.ts';
import { openOrders } from '../duckdbTesting.ts';
import { compileOk } from '../testing.ts';
import type { Row } from '../types.ts';
import { formatIso, parseIso, truncate } from './relativeDate.ts';

let db: Awaited<ReturnType<typeof openOrders>>;
let orders: Row[];

beforeAll(async () => {
    db = await openOrders(ordersDataSource);
    orders = db.run('SELECT * FROM dsv_orders');
});

afterAll(() => db?.close());

type WeekStart = DataSource['weekStart'];

// Tableau's DATEPART in JS. Week 1 holds January 1st, weekday 1 is the first day of the week.
function datePart(iso: string, part: DatePart, weekStart: WeekStart): number {
    const date = parseIso(iso) as Date;
    const daysIntoWeek = (d: Date) =>
        weekStart === 'sunday' ? d.getUTCDay() : (d.getUTCDay() + 6) % 7;
    switch (part) {
        case 'year':
            return date.getUTCFullYear();
        case 'quarter':
            return Math.floor(date.getUTCMonth() / 3) + 1;
        case 'month':
            return date.getUTCMonth() + 1;
        case 'day':
            return date.getUTCDate();
        case 'weekday':
            return daysIntoWeek(date) + 1;
        case 'week': {
            const januaryFirst = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
            const dayOfYear = (date.getTime() - januaryFirst.getTime()) / 86_400_000;
            return Math.floor((dayOfYear + daysIntoWeek(januaryFirst)) / 7) + 1;
        }
        case 'hour':
            return date.getUTCHours();
        case 'minute':
            return date.getUTCMinutes();
        case 'second':
            return date.getUTCSeconds();
    }
}

// SUM(sales) per key, rounded to cents
function salesBy(key: (row: Row) => Scalar) {
    const totals = new Map<string, number>();
    for (const row of orders) {
        const name = JSON.stringify(key(row));
        totals.set(name, (totals.get(name) ?? 0) + Number(row.sales ?? 0));
    }
    return new Map([...totals].map(([name, total]) => [name, Math.round(total * 100) / 100]));
}

function salesByQuery(pill: Pill, dataSource: DataSource = ordersDataSource) {
    const sheet = ordersSheet('sheet1', 'Dates', {
        columns: [pill],
        rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
    });
    const compiled = compileOk(sheet, dataSource);
    const rows = db.run(compiled.sql ?? '');
    const totals = new Map(
        rows.map((row) => [JSON.stringify(row.d0), Math.round(Number(row.m0) * 100) / 100]),
    );
    return { compiled, rows, totals };
}

const parts: DatePart[] = [
    'year',
    'quarter',
    'month',
    'week',
    'weekday',
    'day',
    'hour',
    'minute',
    'second',
];
const levels: DateTrunc[] = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];

describe('date parts: discrete numbers', () => {
    for (const weekStart of ['sunday', 'monday'] as const) {
        for (const part of parts) {
            it(`${part}, weeks starting ${weekStart}`, () => {
                const dataSource = { ...ordersDataSource, weekStart };
                const { totals, compiled } = salesByQuery(
                    { id: 'p1', field: 'order_date', date: { mode: 'part', part } },
                    dataSource,
                );
                expect(totals).toEqual(
                    salesBy((row) => datePart(String(row.order_date), part, weekStart)),
                );
                // A date part is discrete: it draws headers
                expect(compiled.paneLayout.columns.headers).toHaveLength(1);
                expect(compiled.paneLayout.columns.axes).toHaveLength(0);
            });
        }
    }
});

describe('date values: continuous truncations', () => {
    for (const weekStart of ['sunday', 'monday'] as const) {
        for (const level of levels) {
            it(`${level}, weeks starting ${weekStart}`, () => {
                const dataSource = { ...ordersDataSource, weekStart };
                const { totals, compiled } = salesByQuery(
                    { id: 'p1', field: 'order_date', date: { mode: 'trunc', level } },
                    dataSource,
                );
                // A date field truncated to a day or longer stays a DATE, shorter is a timestamp
                const withTime = ['hour', 'minute', 'second'].includes(level);
                expect(totals).toEqual(
                    salesBy((row) => {
                        const start = truncate(
                            parseIso(String(row.order_date)) as Date,
                            level,
                            weekStart,
                        );
                        return formatIso(start, withTime);
                    }),
                );
                // A truncation is continuous: it draws an axis
                expect(compiled.paneLayout.columns.headers).toHaveLength(0);
                expect(compiled.paneLayout.columns.axes).toHaveLength(1);
            });
        }
    }
});

describe('discrete and continuous are a pill choice, not a date choice', () => {
    it('a discrete truncation draws a header per month of each year', () => {
        const { compiled, rows } = salesByQuery({
            id: 'p1',
            field: 'order_date',
            date: { mode: 'trunc', level: 'month' },
            kind: 'discrete',
        });
        const grid = assemble(compiled, rows);
        expect(grid.cols).toHaveLength(24);
        expect(grid.cols[0].tuple).toEqual(['2023-01-01']);
        expect(compiled.paneLayout.columns.headers[0].caption).toBe('MONTH(Order Date)');
    });

    it('a continuous date part draws a numeric axis', () => {
        const { compiled, rows } = salesByQuery({
            id: 'p1',
            field: 'order_date',
            date: { mode: 'part', part: 'quarter' },
            kind: 'continuous',
        });
        const grid = assemble(compiled, rows);
        expect(grid.axes.find((axis) => axis.orientation === 'x')?.domain).toEqual([1, 4]);
    });

    it('a part folds years together, a truncation keeps them apart', () => {
        const part = salesByQuery({
            id: 'p1',
            field: 'order_date',
            date: { mode: 'part', part: 'month' },
        });
        const value = salesByQuery({
            id: 'p1',
            field: 'order_date',
            date: { mode: 'trunc', level: 'month' },
        });
        expect(part.rows).toHaveLength(12);
        expect(value.rows).toHaveLength(24);
    });
});

describe('datetime fields', () => {
    let timed: Awaited<ReturnType<typeof openOrders>>;
    const fields: Field[] = ordersDataSource.fields.map((field) =>
        field.id === 'order_date' ? { ...field, dataType: 'datetime' } : field,
    );
    const dataSource: DataSource = { ...ordersDataSource, fields };

    beforeAll(async () => {
        timed = await openOrders(dataSource);
    });

    afterAll(() => timed?.close());

    it('truncate to a timestamp and filter with timestamp bounds', () => {
        const sheet = ordersSheet('sheet1', 'Timed', {
            columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'day' } }],
            rows: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
            filters: [
                {
                    id: 'f1',
                    field: 'order_date',
                    stage: 'dimension',
                    condition: {
                        kind: 'relativeDate',
                        unit: 'day',
                        mode: 'this',
                        includeNull: false,
                    },
                },
            ],
        });
        const compiled = compileOk(sheet, dataSource, { now: '2024-02-29T15:30:00' });
        expect(compiled.sql).toContain(
            `"order_date" >= TIMESTAMP '2024-02-29 00:00:00' AND "order_date" < TIMESTAMP '2024-03-01 00:00:00'`,
        );
        const rows = timed.run(compiled.sql ?? '');
        // ORD-1028, the leap day
        expect(rows.map((row) => row.d0)).toEqual(['2024-02-29T00:00:00']);
    });

    it('a date list value on a datetime part means midnight', () => {
        const sheet = ordersSheet('sheet1', 'Timed', {
            rows: [{ id: 'p1', field: 'order_id' }],
            filters: [
                {
                    id: 'f1',
                    field: 'order_date',
                    date: { mode: 'trunc', level: 'day' },
                    stage: 'dimension',
                    condition: { kind: 'list', values: ['2024-02-29'], exclude: false },
                },
            ],
        });
        const rows = timed.run(compileOk(sheet, dataSource).sql ?? '');
        expect(rows.map((row) => row.d0)).toEqual(['ORD-1028']);
    });
});
