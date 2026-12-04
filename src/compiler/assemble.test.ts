import type { Scalar } from '../spec/index.ts';
import {
    assemble,
    compareText,
    compareValues,
    headerTree,
    headerTuples,
    runPostSteps,
} from './assemble.ts';
import { compileOk, exampleSheet, table } from './testing.ts';
import type { HeaderLevel } from './types.ts';

function level(column: string, extra: Partial<HeaderLevel> = {}): HeaderLevel {
    return { pill: column, column, caption: column, join: 'nest', direction: 'asc', ...extra };
}

describe('sorting header values', () => {
    it('compares text by code point', () => {
        expect(compareText('Zürich', '東京')).toBeLessThan(0);
        expect(compareText('a', 'ab')).toBeLessThan(0);
        expect(compareText('same', 'same')).toBe(0);
        // UTF-16 puts 😀 (U+1F600, a surrogate pair) before ～ (U+FF5E); code points don't
        expect('😀' < '～').toBe(true);
        expect(compareText('～', '😀')).toBeLessThan(0);
    });

    it('sorts nulls last, numbers by value, and different types apart', () => {
        const values: Scalar[] = [null, 'b', 10, true, 2, 'a', false];
        expect([...values].sort(compareValues)).toEqual([false, true, 2, 10, 'a', 'b', null]);
    });

    it('keeps nulls last when a level sorts descending', () => {
        const rows = table(['d0'], [['a'], [null], ['c'], ['b']]);
        expect(headerTuples([level('d0', { direction: 'desc' })], rows)).toEqual([
            ['c'],
            ['b'],
            ['a'],
            [null],
        ]);
    });

    it('puts fixed members in their own order, unknown values after them', () => {
        const rows = table(['d0'], [['x'], ['p2'], ['p1']]);
        expect(headerTuples([level('d0', { members: ['p2', 'p1'] })], rows)).toEqual([
            ['p2'],
            ['p1'],
            ['x'],
        ]);
    });
});

describe('headerTuples', () => {
    const rows = table(
        ['a', 'b'],
        [
            ['x', 1],
            ['x', 2],
            ['y', 1],
        ],
    );

    it('gives one empty tuple without levels', () => {
        expect(headerTuples([], rows)).toEqual([[]]);
    });

    it('nests: only the combinations in the data', () => {
        expect(headerTuples([level('a'), level('b')], rows)).toEqual([
            ['x', 1],
            ['x', 2],
            ['y', 1],
        ]);
    });

    it('crosses: every combination of each level', () => {
        expect(headerTuples([level('a'), level('b', { join: 'cross' })], rows)).toEqual([
            ['x', 1],
            ['x', 2],
            ['y', 1],
            ['y', 2],
        ]);
    });

    it('treats a missing value as null', () => {
        expect(headerTuples([level('c')], rows)).toEqual([[null]]);
    });
});

describe('headerTree', () => {
    it('spans each header over its tuples and their axis slots', () => {
        const tree = headerTree(
            [
                ['x', 1],
                ['x', 2],
                ['y', 1],
            ],
            2,
            2,
        );
        expect(tree.map((node) => [node.value, node.start, node.span])).toEqual([
            ['x', 0, 4],
            ['y', 4, 2],
        ]);
        expect(tree[0].children.map((node) => [node.value, node.start, node.span])).toEqual([
            [1, 0, 2],
            [2, 2, 2],
        ]);
    });

    it('keeps null apart from the text "null"', () => {
        const tree = headerTree([['null'], [null]], 1, 1);
        expect(tree.map((node) => node.value)).toEqual(['null', null]);
    });
});

describe('runPostSteps', () => {
    it('unpivots Measure Values into one row per measure', () => {
        const rows = table(
            ['d0', 'm0', 'm1'],
            [
                ['East', 1, 2],
                ['West', 3, null],
            ],
        );
        const measures = [
            { pill: 'p4', column: 'm0', caption: 'SUM(Sales)' },
            { pill: 'p5', column: 'm1', caption: 'SUM(Profit)' },
        ];
        expect(runPostSteps([{ kind: 'unpivotMeasureValues', measures }], rows)).toEqual([
            { d0: 'East', m0: 1, m1: 2, $measure_names: 'p4', $measure_values: 1 },
            { d0: 'East', m0: 1, m1: 2, $measure_names: 'p5', $measure_values: 2 },
            { d0: 'West', m0: 3, m1: null, $measure_names: 'p4', $measure_values: 3 },
            { d0: 'West', m0: 3, m1: null, $measure_names: 'p5', $measure_values: null },
        ]);
    });

    it('leaves rows alone without post steps', () => {
        const rows = table(['d0'], [['East']]);
        expect(runPostSteps([], rows)).toBe(rows);
    });
});

describe('assemble', () => {
    it('lays out no panes above the limit, and says so', () => {
        const { sheet, dataSource } = exampleSheet('ex10');
        const compiled = compileOk(sheet, dataSource);
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['East', 'Chairs', 1],
                ['West', 'Phones', 2],
            ],
        );

        const grid = assemble(compiled, rows, { maxPanes: 3 });
        expect(grid.panes).toEqual([]);
        expect(grid.warnings).toEqual([
            { severity: 'warning', message: 'The view has 4 panes, more than 3', path: [] },
        ]);
        // Headers are still there, so the view can offer to draw anyway
        expect(grid.rows).toHaveLength(2);
    });

    it('clamps the page index, and copes with a page-split view without rows', () => {
        const { sheet, dataSource } = exampleSheet('ex9');
        const compiled = compileOk({ ...sheet, filters: [] }, dataSource);
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                [1, 2023, 5],
                [1, 2024, 6],
            ],
        );

        expect(assemble(compiled, rows, { page: 99 }).page).toBe(1);
        expect(assemble(compiled, rows, { page: -3 }).page).toBe(0);

        const empty = assemble(compiled, []);
        expect(empty.pages).toEqual([]);
        expect(empty.page).toBe(0);
        expect(empty.marks).toEqual([]);
        expect(empty.panes).toEqual([]);
        // A measure axis without data still starts at zero
        expect(empty.axes[0].domain).toEqual([0, 0]);
    });

    it('gives a continuous dimension axis without data no range', () => {
        const { sheet, dataSource } = exampleSheet('ex5');
        const grid = assemble(compileOk(sheet, dataSource), []);
        expect(grid.axes[0]).toMatchObject({ id: 'x:p1', domain: null });
    });

    it('stacks negative marks below zero, apart from positive ones', () => {
        const { sheet, dataSource } = exampleSheet('ex8');
        const compiled = compileOk(sheet, dataSource);
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['Furniture', 'Consumer', 30],
                ['Furniture', 'Corporate', -10],
                ['Furniture', 'Home Office', -15],
            ],
        );
        expect(assemble(compiled, rows).axes[0].domain).toEqual([-25, 30]);
    });

    it('stacks marks per position along the other axis (stacked area over time)', () => {
        const { sheet, dataSource } = exampleSheet('ex5');
        const compiled = compileOk(
            {
                ...sheet,
                rows: [sheet.rows[0]],
                layers: [
                    {
                        id: 'l1',
                        markType: 'area',
                        encodings: {
                            color: { id: 'p9', field: 'region' },
                            label: [],
                            detail: [],
                            tooltip: [],
                        },
                    },
                ],
            },
            dataSource,
        );
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['2024-01-01', 'East', 10],
                ['2024-01-01', 'West', 5],
                ['2024-02-01', 'East', 3],
                ['2024-02-01', 'West', 4],
            ],
        );
        // January stacks to 15, February to 7
        expect(assemble(compiled, rows).axes[1].domain).toEqual([0, 15]);
    });
});
