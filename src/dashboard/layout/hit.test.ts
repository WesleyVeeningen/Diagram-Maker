import { addTiled } from './edit.ts';
import { edgeAt, floatingRectAt, previewTiledDrop, tiledTargetAt } from './hit.ts';
import { solveLayout, zoneOf } from './solve.ts';
import { box, dashboard, sheetItem, tile } from './testing.ts';

const viewport = { width: 1000, height: 600 };

describe('edgeAt', () => {
    const rect = { x: 0, y: 0, width: 200, height: 100 };
    it('picks the side by the diagonals', () => {
        expect(edgeAt(rect, { x: 20, y: 50 })).toBe('left');
        expect(edgeAt(rect, { x: 190, y: 50 })).toBe('right');
        expect(edgeAt(rect, { x: 100, y: 10 })).toBe('top');
        expect(edgeAt(rect, { x: 100, y: 90 })).toBe('bottom');
    });
});

describe('tiledTargetAt', () => {
    const d = dashboard(box('n1', 'horizontal', [tile('a'), tile('b')]));
    const layout = solveLayout(d, viewport);

    it('fills an empty dashboard', () => {
        const empty = dashboard(box('n1', 'vertical', []));
        expect(tiledTargetAt(empty, solveLayout(empty, viewport), { x: 500, y: 300 })).toEqual({
            nodeId: 'n1',
            edge: 'fill',
        });
    });

    it('splits the tile under the pointer on its nearest side', () => {
        expect(tiledTargetAt(d, layout, { x: 700, y: 550 })).toEqual({
            nodeId: 'b',
            edge: 'bottom',
        });
        expect(tiledTargetAt(d, layout, { x: 30, y: 300 })).toEqual({ nodeId: 'a', edge: 'left' });
    });

    it('spans the whole side near the canvas edge', () => {
        expect(tiledTargetAt(d, layout, { x: 400, y: 5 })).toEqual({ nodeId: 'n1', edge: 'top' });
    });

    it('has no target off the canvas or on the tile being moved', () => {
        expect(tiledTargetAt(d, layout, { x: -5, y: 300 })).toBeUndefined();
        expect(tiledTargetAt(d, layout, { x: 250, y: 300 }, 'a')).toBeUndefined();
    });
});

describe('previewTiledDrop', () => {
    it('is the rectangle the tile gets after the drop', () => {
        const d = dashboard(box('n1', 'horizontal', [tile('a'), tile('b')]));
        const target = { nodeId: 'a', edge: 'top' as const };
        const preview = previewTiledDrop(
            d,
            { kind: 'new', item: sheetItem('x') },
            target,
            viewport,
        );
        expect(preview).toEqual({ x: 0, y: 0, width: 500, height: 300 });
        const dropped = solveLayout(addTiled(d, sheetItem('x'), target), viewport);
        expect(zoneOf(dropped, 'n2')?.rect).toEqual(preview);
    });

    it('previews a move', () => {
        const d = dashboard(box('n1', 'horizontal', [tile('a'), tile('b'), tile('c')]));
        expect(
            previewTiledDrop(
                d,
                { kind: 'move', nodeId: 'a' },
                { nodeId: 'c', edge: 'right' },
                viewport,
            ),
        ).toEqual({ x: 750, y: 0, width: 250, height: 600 });
    });
});

describe('floatingRectAt', () => {
    it('centres on the pointer and stays on the canvas', () => {
        const canvas = { width: 1000, height: 600 };
        expect(floatingRectAt({ x: 500, y: 300 }, { width: 200, height: 100 }, canvas)).toEqual({
            x: 400,
            y: 250,
            width: 200,
            height: 100,
        });
        expect(floatingRectAt({ x: 990, y: 5 }, { width: 200, height: 100 }, canvas)).toEqual({
            x: 800,
            y: 0,
            width: 200,
            height: 100,
        });
    });
});
