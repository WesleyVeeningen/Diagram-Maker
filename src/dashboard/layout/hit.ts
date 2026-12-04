// Where a drag over the canvas would land: which tile gets split and on which side, and the
// rectangle the new tile will take. Pure, so the drop indicator and the drop itself can't
// disagree.
import type { Dashboard, DashboardItem, Id, LayoutNode } from '../../spec/index.ts';
import { detachNode, dropIntoTiled, itemNode, locateNode, nodeIdMaker } from './edit.ts';
import { rectOf, solveLayout } from './solve.ts';
import type { DropEdge, Point, Rect, Size, SolvedLayout, TiledDropTarget } from './types.ts';

// Within this many pixels of the canvas edge, a drop spans the whole side of the dashboard
export const OUTER_BAND = 14;

const contains = (rect: Rect, p: Point) =>
    p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height;

// The side of a rectangle a point is closest to, by the diagonals: the rectangle is cut
// into four triangles, one per side
export function edgeAt(rect: Rect, p: Point): Exclude<DropEdge, 'fill'> {
    const dx = (p.x - (rect.x + rect.width / 2)) / Math.max(1, rect.width / 2);
    const dy = (p.y - (rect.y + rect.height / 2)) / Math.max(1, rect.height / 2);
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
    return dy < 0 ? 'top' : 'bottom';
}

// The tiled drop target under a point, or undefined when the point is off the canvas or on
// the tile being moved. Floating tiles don't take tiled drops: the tile under them does.
export function tiledTargetAt(
    dashboard: Dashboard,
    layout: SolvedLayout,
    p: Point,
    moving?: Id,
): TiledDropTarget | undefined {
    const canvas = { x: 0, y: 0, ...layout.canvas };
    if (!contains(canvas, p)) return undefined;
    const root = dashboard.root;

    // An empty dashboard: the first tile fills it
    if (root.type === 'container' && root.children.length === 0) {
        return { nodeId: root.id, edge: 'fill' };
    }

    // Near the edge of the canvas: a tile across the whole side
    const fromEdge = {
        left: p.x,
        right: canvas.width - p.x,
        top: p.y,
        bottom: canvas.height - p.y,
    };
    const [nearest, distance] = Object.entries(fromEdge).sort((a, b) => a[1] - b[1])[0];
    if (distance < OUTER_BAND && root.id !== moving) {
        return { nodeId: root.id, edge: nearest as DropEdge };
    }

    // The tile under the point, split on the side nearest to it. The deepest tile wins.
    const zone = layout.zones
        .filter((z) => !z.floating && contains(z.rect, p))
        .sort((a, b) => b.depth - a.depth)[0];
    if (!zone || zone.nodeId === moving) return undefined;
    // Inside a moved container: nowhere
    if (moving) {
        const located = locateNode(dashboard, moving);
        if (located && findIn(located.node, zone.nodeId)) return undefined;
    }
    return { nodeId: zone.nodeId, edge: edgeAt(zone.rect, p) };
}

function findIn(node: LayoutNode, id: Id): boolean {
    if (node.id === id) return true;
    return node.type === 'container' && node.children.some((child) => findIn(child, id));
}

// What is dropped: a new tile, or a tile already on the dashboard
export type DropSubject = { kind: 'new'; item: DashboardItem } | { kind: 'move'; nodeId: Id };

// The rectangle the dropped tile would take: the drop is made on a copy and solved
export function previewTiledDrop(
    dashboard: Dashboard,
    subject: DropSubject,
    target: TiledDropTarget,
    canvas: Size,
): Rect | undefined {
    const newId = nodeIdMaker(dashboard);
    let base = dashboard;
    let node: LayoutNode;
    if (subject.kind === 'new') {
        node = itemNode(newId(), subject.item);
    } else {
        const detached = detachNode(dashboard, subject.nodeId);
        if (!detached.node || !locateNode(detached.dashboard, target.nodeId)) return undefined;
        base = detached.dashboard;
        node = detached.node;
    }
    const root = dropIntoTiled(base.root, node, target, newId);
    // Same canvas as on screen, so a fixed or scrolled canvas previews like it will drop
    const layout = solveLayout({ ...base, root, size: { mode: 'fixed', ...canvas } }, canvas);
    return rectOf(layout, node.id);
}

// Where a new floating tile goes: centred on the pointer, kept on the canvas
export function floatingRectAt(p: Point, size: Size, canvas: Size): Rect {
    const width = Math.min(size.width, canvas.width);
    const height = Math.min(size.height, canvas.height);
    const x = Math.min(Math.max(0, p.x - width / 2), canvas.width - width);
    const y = Math.min(Math.max(0, p.y - height / 2), canvas.height - height);
    return { x: Math.round(x), y: Math.round(y), width, height };
}

// The size a new floating tile starts at
export function defaultFloatingSize(item: DashboardItem): Size {
    switch (item.kind) {
        case 'sheet':
            return { width: 360, height: 260 };
        case 'text':
            return { width: 280, height: 48 };
        case 'blank':
            return { width: 160, height: 120 };
        default:
            return { width: 200, height: 160 };
    }
}
