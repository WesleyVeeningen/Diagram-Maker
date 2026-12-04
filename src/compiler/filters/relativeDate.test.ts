// Relative date ranges, worked out by hand on a calendar
import type { DateTrunc } from '../../spec/index.ts';
import { formatIso, parseIso, relativeDateRange } from './relativeDate.ts';

type Mode = Parameters<typeof relativeDateRange>[1];

function range(
    unit: DateTrunc,
    mode: Mode,
    n: number,
    anchor: string,
    weekStart: 'sunday' | 'monday' = 'sunday',
) {
    const { start, end } = relativeDateRange(unit, mode, n, parseIso(anchor) as Date, weekStart);
    const withTime = ['hour', 'minute', 'second'].includes(unit);
    return [formatIso(start, withTime), formatIso(end, withTime)];
}

describe('relativeDateRange', () => {
    // 2024-03-06 is a Wednesday
    const anchor = '2024-03-06';

    it.each([
        ['year', 'previous', 1, ['2023-01-01', '2024-01-01']],
        ['year', 'this', 1, ['2024-01-01', '2025-01-01']],
        ['year', 'next', 1, ['2025-01-01', '2026-01-01']],
        ['quarter', 'previous', 1, ['2023-10-01', '2024-01-01']],
        ['quarter', 'lastN', 2, ['2023-10-01', '2024-04-01']],
        ['month', 'this', 1, ['2024-03-01', '2024-04-01']],
        ['month', 'lastN', 3, ['2024-01-01', '2024-04-01']],
        ['month', 'nextN', 3, ['2024-03-01', '2024-06-01']],
        ['month', 'toDate', 1, ['2024-03-01', '2024-03-07']],
        ['year', 'toDate', 1, ['2024-01-01', '2024-03-07']],
        ['week', 'this', 1, ['2024-03-03', '2024-03-10']],
        ['week', 'previous', 1, ['2024-02-25', '2024-03-03']],
        ['day', 'previous', 1, ['2024-03-05', '2024-03-06']],
        ['day', 'lastN', 7, ['2024-02-29', '2024-03-07']],
    ] as const)('%s %s %d', (unit, mode, n, expected) => {
        expect(range(unit, mode, n, anchor)).toEqual(expected);
    });

    it('starts weeks on Monday when the data source says so', () => {
        expect(range('week', 'this', 1, anchor, 'monday')).toEqual(['2024-03-04', '2024-03-11']);
        // A Sunday belongs to the week before when weeks start on Monday
        expect(range('week', 'this', 1, '2024-03-03', 'monday')).toEqual([
            '2024-02-26',
            '2024-03-04',
        ]);
    });

    it('crosses year ends and leap days', () => {
        expect(range('month', 'next', 1, '2023-12-31')).toEqual(['2024-01-01', '2024-02-01']);
        expect(range('month', 'previous', 1, '2024-03-31')).toEqual(['2024-02-01', '2024-03-01']);
        expect(range('year', 'previous', 1, '2024-02-29')).toEqual(['2023-01-01', '2024-01-01']);
    });

    it('works on hours, minutes and seconds from a datetime anchor', () => {
        const now = '2024-03-06T13:45:30';
        expect(range('hour', 'previous', 1, now)).toEqual([
            '2024-03-06T12:00:00',
            '2024-03-06T13:00:00',
        ]);
        expect(range('minute', 'lastN', 15, now)).toEqual([
            '2024-03-06T13:31:00',
            '2024-03-06T13:46:00',
        ]);
        expect(range('hour', 'toDate', 1, now)).toEqual([
            '2024-03-06T13:00:00',
            '2024-03-06T13:45:31',
        ]);
    });

    it('reads ISO dates and rejects anything else', () => {
        expect(parseIso('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z');
        expect(parseIso('2024-02-29 08:15')?.toISOString()).toBe('2024-02-29T08:15:00.000Z');
        expect(parseIso('29/02/2024')).toBeUndefined();
    });
});
