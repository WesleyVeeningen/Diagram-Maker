import { addDashboard, type Dashboard } from '../../spec/index.ts';
import { blankWorkbook, deepFreeze, expectValid } from '../../spec/testing.ts';
import { updateDashboardIn } from '../workbook.ts';
import {
    addFloating,
    addTiled,
    bringToFront,
    dropIntoTiled,
    moveToFloating,
    moveToTiled,
    removeNode,
    resizeSplit,
    sendToBack,
    setFloatingRect,
    updateItem,
} from './edit.ts';
import { solveLayout, zoneOf } from './solve.ts';
import { box, dashboard, sheetItem, tile } from './testing.ts';

const viewport = { width: 1000, height: 600 };
const ids = (prefix = 'w') => {
    let n = 0;
    return () => `${prefix}${++n}`;
};
// The tree as nested ids: ['n1', 'a', ['n2', 'b', 'c']]
type Shape = string | Shape[];
function shape(node: Dashboard['root']): Shape {
    return node.type === 'item'
        ? node.id
        : [node.id + ':' + node.direction[0], ...node.children.map(shape)];
}

describe('dropIntoTiled', () => {
    const root = deepFreeze(box('n1', 'horizontal', [tile('a'), tile('b')]));

    it('fills an empty container', () => {
        const next = dropIntoTiled(
            box('n1', 'vertical', []),
            tile('x'),
            { nodeId: 'n1', edge: 'fill' },
            ids(),
        );
        expect(shape(next)).toEqual(['n1:v', 'x']);
    });

    it('becomes a neighbour when the parent runs the same way, taking half the space', () => {
        const next = dropIntoTiled(root, tile('x'), { nodeId: 'b', edge: 'left' }, ids());
        expect(shape(next)).toEqual(['n1:h', 'a', 'x', 'b']);
        const layout = solveLayout(dashboard(next), viewport);
        expect(zoneOf(layout, 'a')?.rect.width).toBe(500);
        expect(zoneOf(layout, 'x')?.rect).toEqual({ x: 500, y: 0, width: 250, height: 600 });
        expect(zoneOf(layout, 'b')?.rect.width).toBe(250);
    });

    it('wraps the target in a new container when the parent runs the other way', () => {
        const next = dropIntoTiled(root, tile('x'), { nodeId: 'a', edge: 'bottom' }, ids());
        expect(shape(next)).toEqual(['n1:h', ['w1:v', 'a', 'x'], 'b']);
        const layout = solveLayout(dashboard(next), viewport);
        expect(zoneOf(layout, 'x')?.rect).toEqual({ x: 0, y: 300, width: 500, height: 300 });
    });

    it('splits a fixed tile by pixels', () => {
        const fixed = box('n1', 'horizontal', [tile('a'), tile('b', { mode: 'fixed', px: 300 })]);
        const next = dropIntoTiled(fixed, tile('x'), { nodeId: 'b', edge: 'right' }, ids());
        if (next.type !== 'container') throw new Error('container expected');
        expect(next.children.map((c) => c.size)).toEqual([
            undefined,
            { mode: 'fixed', px: 150 },
            { mode: 'fixed', px: 150 },
        ]);
    });

    it('adds to the start or end of a container running that way (the outer band)', () => {
        expect(
            shape(dropIntoTiled(root, tile('x'), { nodeId: 'n1', edge: 'left' }, ids())),
        ).toEqual(['n1:h', 'x', 'a', 'b']);
        // The other way wraps the whole root
        expect(shape(dropIntoTiled(root, tile('x'), { nodeId: 'n1', edge: 'top' }, ids()))).toEqual(
            ['w1:v', 'x', ['n1:h', 'a', 'b']],
        );
    });
});

describe('removeNode', () => {
    it('collapses a container left with one child into that child', () => {
        const d = deepFreeze(
            dashboard(
                box('n1', 'horizontal', [
                    box('n2', 'vertical', [tile('a'), tile('b')], {
                        size: { mode: 'fixed', px: 300 },
                    }),
                    tile('c'),
                ]),
            ),
        );
        const next = removeNode(d, 'b');
        expect(shape(next.root)).toEqual(['n1:h', 'a', 'c']);
        // 'a' takes over the container's place and fixed width
        expect(next.root.type === 'container' && next.root.children[0].size).toEqual({
            mode: 'fixed',
            px: 300,
        });
    });

    it('keeps the root, even empty', () => {
        const d = deepFreeze(dashboard(box('n1', 'vertical', [tile('a')])));
        expect(shape(removeNode(d, 'a').root)).toEqual(['n1:v']);
        expect(removeNode(d, 'n1')).toBe(d);
    });

    it('removes floating tiles', () => {
        const d = deepFreeze(
            dashboard(box('n1', 'vertical', []), {
                floating: [{ node: tile('f'), x: 0, y: 0, width: 10, height: 10 }],
            }),
        );
        expect(removeNode(d, 'f').floating).toEqual([]);
        expect(removeNode(d, 'nope')).toBe(d);
    });
});

describe('moving tiles', () => {
    const d = deepFreeze(dashboard(box('n1', 'horizontal', [tile('a'), tile('b'), tile('c')])));

    it('moves a tile to another side of another tile', () => {
        const next = moveToTiled(d, 'a', { nodeId: 'c', edge: 'bottom' });
        expect(shape(next.root)).toEqual(['n1:h', 'b', ['n2:v', 'c', 'a']]);
    });

    it('changes nothing when dropped where it already is', () => {
        expect(moveToTiled(d, 'a', { nodeId: 'b', edge: 'left' })).toBe(d);
        expect(moveToTiled(d, 'a', { nodeId: 'a', edge: 'right' })).toBe(d);
    });

    it('refuses to drop a container into itself', () => {
        const nested = deepFreeze(
            dashboard(
                box('n1', 'horizontal', [box('n2', 'vertical', [tile('a'), tile('b')]), tile('c')]),
            ),
        );
        expect(moveToTiled(nested, 'n2', { nodeId: 'a', edge: 'left' })).toBe(nested);
    });

    it('floats a tiled tile and tiles a floating one', () => {
        const floated = moveToFloating(d, 'b', { x: 10.4, y: 20, width: 300, height: 200 });
        expect(shape(floated.root)).toEqual(['n1:h', 'a', 'c']);
        expect(floated.floating).toEqual([
            { node: tile('b'), x: 10, y: 20, width: 300, height: 200 },
        ]);

        const tiled = moveToTiled(floated, 'b', { nodeId: 'a', edge: 'right' });
        expect(tiled.floating).toEqual([]);
        expect(shape(tiled.root)).toEqual(['n1:h', 'a', 'b', 'c']);
    });

    it('moves a floating tile and brings it to the front', () => {
        const two = addFloating(
            addFloating(d, sheetItem('s1'), { x: 0, y: 0, width: 100, height: 100 }),
            sheetItem('s2'),
            { x: 0, y: 0, width: 100, height: 100 },
        );
        expect(two.floating.map((f) => f.node.id)).toEqual(['n2', 'n3']);
        const moved = moveToFloating(two, 'n2', { x: 40, y: 50, width: 100, height: 100 });
        expect(moved.floating.map((f) => [f.node.id, f.x, f.y])).toEqual([
            ['n3', 0, 0],
            ['n2', 40, 50],
        ]);
        expect(sendToBack(moved, 'n2').floating[0].node.id).toBe('n2');
        expect(bringToFront(moved, 'n2')).toBe(moved);
        expect(setFloatingRect(moved, 'n2', { x: 40, y: 50, width: 100, height: 100 })).toBe(moved);
    });
});

describe('resizeSplit', () => {
    const d = deepFreeze(
        dashboard(
            box('n1', 'horizontal', [tile('a'), tile('b'), tile('c', { mode: 'fixed', px: 200 })]),
        ),
    );

    it('moves the split exactly by the delta between two fill tiles', () => {
        const layout = solveLayout(d, viewport);
        const next = resizeSplit(d, layout, 'n1', 0, 100);
        const after = solveLayout(next, viewport);
        expect(zoneOf(after, 'a')?.rect.width).toBe(500);
        expect(zoneOf(after, 'b')?.rect.width).toBe(300);
        expect(zoneOf(after, 'c')?.rect.width).toBe(200);
    });

    it('gives a fixed tile new pixels', () => {
        const layout = solveLayout(d, viewport);
        const next = resizeSplit(d, layout, 'n1', 1, -100);
        expect(next.root.type === 'container' && next.root.children[2].size).toEqual({
            mode: 'fixed',
            px: 300,
        });
    });

    it('stops at the minimum size', () => {
        const layout = solveLayout(d, viewport);
        const next = resizeSplit(d, layout, 'n1', 0, 10_000);
        expect(zoneOf(solveLayout(next, viewport), 'b')?.rect.width).toBe(120);
    });

    it('turns off distribute evenly', () => {
        const even = deepFreeze(
            dashboard(box('n1', 'vertical', [tile('a'), tile('b')], { distributeEvenly: true })),
        );
        const next = resizeSplit(even, solveLayout(even, viewport), 'n1', 0, 60);
        expect(next.root.type === 'container' && next.root.distributeEvenly).toBe(false);
        expect(zoneOf(solveLayout(next, viewport), 'a')?.rect.height).toBe(360);
    });

    it('changes nothing for a zero delta', () => {
        expect(resizeSplit(d, solveLayout(d, viewport), 'n1', 0, 0)).toBe(d);
    });
});

describe('in a workbook', () => {
    it('keeps the workbook valid through adding, moving and removing', () => {
        let wb = addDashboard(blankWorkbook());
        const edit = (update: (d: Dashboard) => Dashboard) => {
            wb = updateDashboardIn(wb, 'dashboard1', update);
        };
        edit((d) => addTiled(d, sheetItem('sheet1'), { nodeId: 'n1', edge: 'fill' }));
        edit((d) => addTiled(d, { kind: 'text', text: 'Title' }, { nodeId: 'n2', edge: 'top' }));
        edit((d) => addFloating(d, { kind: 'blank' }, { x: 5, y: 5, width: 50, height: 50 }));
        edit((d) => updateItem(d, 'n3', () => ({ kind: 'text', text: 'Sales' })));
        expectValid(wb);
        expect(shape(wb.dashboards[0].root)).toEqual(['n1:v', 'n3', 'n2']);

        edit((d) => moveToTiled(d, 'n4', { nodeId: 'n2', edge: 'right' }));
        expect(shape(wb.dashboards[0].root)).toEqual(['n1:v', 'n3', ['n5:h', 'n2', 'n4']]);
        expectValid(wb);

        edit((d) => removeNode(d, 'n2'));
        expect(shape(wb.dashboards[0].root)).toEqual(['n1:v', 'n3', 'n4']);
        expectValid(wb);
    });
});
