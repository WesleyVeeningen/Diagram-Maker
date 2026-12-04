import { formatAlgebra, shelfAlgebra } from './algebra.ts';
import type { AlgebraExpr, AxisSlot, HeaderLevel } from './types.ts';

const O = (caption: string): AlgebraExpr => ({ op: 'field', pill: caption, type: 'O', caption });
const Q = (caption: string): AlgebraExpr => ({ op: 'field', pill: caption, type: 'Q', caption });

function header(caption: string, join: 'nest' | 'cross' = 'nest'): HeaderLevel {
    return { pill: caption, column: caption, caption, join, direction: 'asc' };
}

function slot(...captions: string[]): AxisSlot {
    return {
        pills: captions.map((caption) => ({
            pill: caption,
            column: caption,
            caption,
            layer: 'l1',
            includeZero: true,
        })),
        synchronized: false,
    };
}

describe('shelfAlgebra', () => {
    it('is empty for an empty shelf', () => {
        expect(shelfAlgebra([], [])).toEqual({ op: 'empty' });
    });

    it('nests discrete pills, and crosses them with Show Empty', () => {
        expect(shelfAlgebra([header('A'), header('B')], [])).toEqual({
            op: 'nest',
            terms: [O('A'), O('B')],
        });
        expect(shelfAlgebra([header('A'), header('B', 'cross')], [])).toEqual({
            op: 'cross',
            terms: [O('A'), O('B')],
        });
    });

    it('crosses headers with concatenated axes', () => {
        expect(shelfAlgebra([header('Region')], [slot('Sales'), slot('Profit')])).toEqual({
            op: 'cross',
            terms: [O('Region'), { op: 'concat', terms: [Q('Sales'), Q('Profit')] }],
        });
    });

    it('layers a dual axis slot', () => {
        expect(shelfAlgebra([], [slot('Sales', 'Profit')])).toEqual({
            op: 'layer',
            terms: [Q('Sales'), Q('Profit')],
        });
    });
});

describe('formatAlgebra', () => {
    it('prints the Polaris operators', () => {
        expect(formatAlgebra({ op: 'nest', terms: [O('A'), O('B')] })).toBe('A / B');
        expect(formatAlgebra({ op: 'cross', terms: [O('A'), O('B')] })).toBe('A × B');
        expect(formatAlgebra({ op: 'concat', terms: [Q('S'), Q('P')] })).toBe('S + P');
        expect(formatAlgebra({ op: 'layer', terms: [Q('S'), Q('P')] })).toBe('dual(S, P)');
        expect(formatAlgebra({ op: 'empty' })).toBe('∅');
    });

    it('adds parentheses where precedence needs them (cross > nest > concat)', () => {
        const nestedRows = shelfAlgebra([header('Category'), header('Sub')], [slot('Profit')]);
        expect(formatAlgebra(nestedRows)).toBe('(Category / Sub) × Profit');

        const concat = shelfAlgebra([header('Region')], [slot('Sales'), slot('Profit')]);
        expect(formatAlgebra(concat)).toBe('Region × (Sales + Profit)');

        const crossed = shelfAlgebra([header('Year'), header('Region', 'cross')], [slot('S')]);
        expect(formatAlgebra(crossed)).toBe('Year × Region × S');
    });
});
