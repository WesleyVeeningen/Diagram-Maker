// Step 9 tests on single mark values: the same rules as the SQL predicates
import { maskMarks, passes } from './mask.ts';

describe('passes', () => {
    it('list: null is a member like any other', () => {
        const keep = { kind: 'list' as const, values: ['West', null], exclude: false };
        expect([passes('West', keep), passes(null, keep), passes('East', keep)]).toEqual([
            true,
            true,
            false,
        ]);
        expect(passes(null, { ...keep, values: ['West'], exclude: true })).toBe(true);
    });

    it('range: inclusive bounds, an exclusive end for relative dates, nulls on request', () => {
        const keep = { kind: 'range' as const, min: 1, max: 3, includeNull: false };
        expect([0, 1, 3, 4].map((value) => passes(value, keep))).toEqual([
            false,
            true,
            true,
            false,
        ]);
        expect(passes(null, keep)).toBe(false);
        expect(passes(null, { ...keep, includeNull: true })).toBe(true);

        const months = {
            kind: 'range' as const,
            min: '2024-07-01',
            before: '2025-01-01',
            includeNull: false,
        };
        expect(
            ['2024-06-01', '2024-07-01', '2024-12-01', '2025-01-01'].map((v) => passes(v, months)),
        ).toEqual([false, true, true, false]);
    });

    it('special and wildcard', () => {
        expect(passes(null, { kind: 'special', keep: 'null' })).toBe(true);
        expect(passes(0, { kind: 'special', keep: 'nonNull' })).toBe(true);

        const desk = {
            kind: 'wildcard' as const,
            mode: 'contains' as const,
            pattern: 'DESK',
            exclude: false,
        };
        expect(passes('Fold Desk 120', desk)).toBe(true);
        expect(passes(null, desk)).toBe(false);
        expect(passes(null, { ...desk, exclude: true })).toBe(true);
        expect(passes('Phone', { ...desk, pattern: '' })).toBe(true);
        expect(passes('nova phone x', { ...desk, mode: 'exact', pattern: 'Nova Phone X' })).toBe(
            true,
        );
        expect(passes('Nova', { ...desk, mode: 'endsWith', pattern: 'VA' })).toBe(true);
    });
});

it('maskMarks keeps the passing marks and leaves them untouched', () => {
    const marks = [{ d0: 'a' }, { d0: 'b' }];
    const kept = maskMarks(marks, 'd0', { kind: 'list', values: ['b'], exclude: false });
    expect(kept).toEqual([{ d0: 'b' }]);
    expect(kept[0]).toBe(marks[1]);
});
