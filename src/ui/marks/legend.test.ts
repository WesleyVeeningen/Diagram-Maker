import { describe, expect, it } from 'vitest';
import { buildScene, type RenderEncoding, type Row } from '../../render/index.ts';
import { assemble } from '../../render/fixtures.ts';
import { testTheme } from '../../render/testing.ts';
import { keysFor, legendField } from './legend.ts';

const rows: Row[] = [
    { k: 'A', s: 'x', v: 1 },
    { k: 'A', s: 'y', v: 2 },
    { k: 'B', s: 'x', v: 3 },
];
const layout = assemble(rows, { rows: ['k'], cols: [], x: { field: 'v', stack: true } });
const size = { width: 400, height: 300 };

describe('legend helpers', () => {
    it('finds the marks of one colour entry', () => {
        const encoding: RenderEncoding = {
            markType: 'bar',
            color: { field: 's', type: 'discrete' },
        };
        const scene = buildScene(layout, rows, encoding, { theme: testTheme, size });
        const legend = scene.legends[0];
        const field = legendField(legend, 0, encoding)!;
        expect(field).toBe('s');
        const named = new Set(legend.entries.map((e) => e.value));
        const x = legend.entries.find((e) => e.value === 'x')!;
        expect(keysFor(scene, rows, field, x, named)).toEqual([
            ['A', 'x'],
            ['B', 'x'],
        ]);
    });

    it('has no field for a continuous legend', () => {
        const encoding: RenderEncoding = {
            markType: 'bar',
            color: { field: 'v', type: 'continuous' },
        };
        const scene = buildScene(layout, rows, encoding, { theme: testTheme, size });
        expect(scene.legends[0].kind).toBe('sequential');
        expect(scene.legends[0].stops).toEqual(testTheme.sequential);
        expect(legendField(scene.legends[0], 0, encoding)).toBeUndefined();
    });

    it('matches every folded member to Other', () => {
        const many: Row[] = Array.from({ length: 5 }, (_, i) => ({ k: `m${i}`, v: i + 1 }));
        const encoding: RenderEncoding = {
            markType: 'circle',
            color: { field: 'k', type: 'discrete' },
        };
        const grid = assemble(many, { rows: [], cols: [], x: { field: 'v' }, y: { field: 'v' } });
        const scene = buildScene(grid, many, encoding, { theme: testTheme, size });
        const legend = scene.legends[0];
        const other = legend.entries.at(-1)!;
        expect(other.label).toBe('Other');
        const named = new Set(legend.entries.map((e) => e.value));
        // Three slots for circles: two named members, the other three fold
        expect(keysFor(scene, many, 'k', other, named)).toHaveLength(3);
    });
});
