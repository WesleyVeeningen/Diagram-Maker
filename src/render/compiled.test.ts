// The real pipeline: spec example → compile → assemble → fromPaneGrid → buildScene.

import { describe, expect, it } from 'vitest';
import { assemble, compile, type QueryColumn, type Row } from '../compiler/index.ts';
import { chartExamples } from '../spec/examples/charts.ts';
import type { Scalar } from '../spec/index.ts';
import { fromPaneGrid } from './compiled.ts';
import { buildScene } from './scene.ts';
import { testTheme } from './testing.ts';

const size = { width: 800, height: 500 };

/** A few values per column, crossed into rows, with measures from a fixed sequence. */
function rowsFor(columns: QueryColumn[]): Row[] {
    const dims = columns.filter((c) => c.role === 'dimension');
    const domain = (c: QueryColumn): Scalar[] => {
        if (c.date?.mode === 'part') return [2024, 2025, 2026];
        if (c.date) return ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'];
        return ['A', 'B', 'C'];
    };
    let rows: Row[] = [{}];
    for (const d of dims) rows = rows.flatMap((r) => domain(d).map((v) => ({ ...r, [d.name]: v })));
    let n = 7;
    return rows.map((r) => {
        const out: Row = { ...r };
        for (const m of columns.filter((c) => c.role === 'measure'))
            out[m.name] = (n = (n * 37) % 101) * 100 - 2000;
        return out;
    });
}

function pipeline(id: string) {
    const ex = chartExamples.find((e) => e.id === id)!;
    const result = compile(ex.workbook.sheets[0], ex.workbook.dataSources[0]);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const grid = assemble(result, rowsFor(result.plan.columns));
    const input = fromPaneGrid(grid, result.paneLayout);
    const scene = buildScene(input.layout, input.rows, input.encoding, { theme: testTheme, size });
    return { grid, input, scene };
}

describe('fromPaneGrid', () => {
    it.each(['ex1', 'ex2', 'ex3', 'ex5', 'ex6', 'ex7', 'ex8', 'ex10'])(
        '%s renders a mark per row per pane',
        (id) => {
            const { grid, scene } = pipeline(id);
            // Concatenated measures (ex5) draw each row once per measure pane.
            expect(scene.marks).toHaveLength(grid.panes.reduce((n, p) => n + p.marks.length, 0));
            expect(scene.marks.length).toBeGreaterThanOrEqual(grid.marks.length);
            expect(scene.panes).toHaveLength(grid.panes.length);
            for (const m of scene.marks)
                for (const v of Object.values(m.bounds)) expect(Number.isFinite(v)).toBe(true);
        },
    );

    it('ex7 small multiples: nested row headers, one x axis per pane column', () => {
        const { scene, input } = pipeline('ex7');
        expect(input.encoding.markType).toBe('bar');
        const rowLeaves = scene.headers.filter(
            (h) => h.key.axis === 'row' && h.key.path.length === 2,
        );
        const cols = scene.headers.filter((h) => h.key.axis === 'col');
        expect(rowLeaves).toHaveLength(9);
        expect(cols).toHaveLength(3);
        expect(scene.axes.filter((a) => a.rect.y > scene.panes[0].rect.y)).toHaveLength(3);
        // Captions come from the compiler.
        expect(scene.axes.length).toBeGreaterThan(0);
        expect(JSON.stringify(scene.over)).toContain('SUM(Sales)');
    });

    it('ex5 concatenated measures: a row of panes per measure, each with its own axis', () => {
        const { scene } = pipeline('ex5');
        const ys = new Set(
            scene.axes.filter((a) => a.rect.x < scene.panes[0].rect.x).map((a) => a.id),
        );
        expect(ys.size).toBe(2);
        expect(scene.series.length).toBeGreaterThanOrEqual(2);
    });

    it('ex8 stacks colour segments within each bar', () => {
        const { scene, input } = pipeline('ex8');
        expect(input.encoding.stack).toBe(true);
        expect(input.encoding.color?.type).toBe('discrete');
        expect(scene.legends[0].entries).toHaveLength(3);
    });
});
