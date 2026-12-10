import { describe, expect, it } from 'vitest';
import { discreteDomain } from './color.ts';

describe('discreteDomain', () => {
    it('sorts text by code point, not by the machine locale', () => {
        // localeCompare puts "apple" before "Zürich" and "é" before "f". Code points put
        // every capital before every lower-case letter and "é" (U+00E9) after "f".
        const rows = ['Zürich', 'apple', 'é', 'f', 'Berlin', '東京'].map((city) => ({ city }));
        expect(discreteDomain(rows, 'city')).toEqual([
            'Berlin',
            'Zürich',
            'apple',
            'f',
            'é',
            '東京',
        ]);
    });

    it('keeps nulls last and numbers numeric', () => {
        const rows = [{ v: null }, { v: 10 }, { v: 9 }, { v: 'a' }];
        expect(discreteDomain(rows, 'v')).toEqual([9, 10, 'a', null]);
    });

    it('sorts characters outside the BMP after the BMP, by code point', () => {
        // UTF-16 order would put 😀 (D83D DE00) before U+FF5E
        const rows = ['😀', '～'].map((v) => ({ v }));
        expect(discreteDomain(rows, 'v')).toEqual(['～', '😀']);
    });
});
