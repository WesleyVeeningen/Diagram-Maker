import { highlight, type Segment } from './highlight.ts';

// [text, kind] pairs, so a failure reads like the formula
function pieces(source: string, segments: Segment[]) {
    return segments.map((s) => [source.slice(s.from, s.to), s.kind, ...(s.error ? ['error'] : [])]);
}

describe('highlight', () => {
    it('colours every token and covers every character', () => {
        const source = 'IF SUM([Sales]) > 1.5 THEN "big" ELSE #2024-01-01# END';
        const segments = highlight(source);
        expect(segments.map((s) => source.slice(s.from, s.to)).join('')).toBe(source);
        expect(pieces(source, segments).filter(([, kind]) => kind !== 'plain')).toEqual([
            ['IF', 'keyword'],
            ['SUM', 'function'],
            ['(', 'punctuation'],
            ['[Sales]', 'field'],
            [')', 'punctuation'],
            ['>', 'operator'],
            ['1.5', 'number'],
            ['THEN', 'keyword'],
            ['"big"', 'string'],
            ['ELSE', 'keyword'],
            ['#2024-01-01#', 'date'],
            ['END', 'keyword'],
        ]);
    });

    it('marks both halves of a parameter reference and the dot between them', () => {
        const source = '[Parameters].[Top N]';
        expect(pieces(source, highlight(source))).toEqual([
            ['[Parameters]', 'parameter'],
            ['.', 'parameter'],
            ['[Top N]', 'parameter'],
        ]);
    });

    it('colours comments', () => {
        const source = 'SUM([Sales]) // total\n/* note */ + 1';
        const kinds = pieces(source, highlight(source));
        expect(kinds).toContainEqual([' // total\n/* note */ ', 'comment']);
    });

    it('keeps colouring up to a lexing error and leaves the rest plain', () => {
        const source = 'SUM([Sales]) + "unclosed';
        const segments = pieces(source, highlight(source));
        expect(segments.slice(0, 4)).toEqual([
            ['SUM', 'function'],
            ['(', 'punctuation'],
            ['[Sales]', 'field'],
            [')', 'punctuation'],
        ]);
        expect(segments[segments.length - 1]).toEqual([' "unclosed', 'plain']);
    });

    it('splits segments where an error starts and ends', () => {
        const source = 'SUM([Profit]) / [Sales]';
        const error = { severity: 'error' as const, message: 'x', from: 17, to: 22 };
        const segments = pieces(source, highlight(source, [error]));
        expect(segments).toContainEqual(['[', 'field']);
        expect(segments).toContainEqual(['Sales', 'field', 'error']);
        expect(segments).toContainEqual([']', 'field']);
    });

    it('ignores warnings and zero-width errors', () => {
        const source = 'SUM([Sales])';
        const segments = highlight(source, [
            { severity: 'warning', message: 'w', from: 0, to: 3 },
            { severity: 'error', message: 'e', from: 5, to: 5 },
        ]);
        expect(segments.some((s) => s.error)).toBe(false);
    });
});
