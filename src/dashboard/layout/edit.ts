// Editing the layout: add, move, remove and resize tiles, tiled and floating. Pure: every
// function returns a new dashboard, or the very same one when nothing changed, so the
// editor store adds no undo step for a drag that ends where it started.
import {
    dashboardIds,
    nextId,
    type Dashboard,
    type DashboardItem,
    type DashboardSize,
    type Floating,
    type Id,
    type LayoutContainer,
    type LayoutItem,
    type LayoutNode,
} from '../../spec/index.ts';
import { minNodeSize } from './solve.ts';
import type { DropEdge, Rect, SolvedLayout, TiledDropTarget } from './types.ts';

type TileSize = LayoutItem['size'];

// A fresh layout node id for this dashboard: n1, n2, ...
export function newNodeId(dashboard: Dashboard, extra: Id[] = []): Id {
    return nextId('n', [...dashboardIds(dashboard), ...extra]);
}

// Hands out node ids one by one, so one edit can make several nodes
export function nodeIdMaker(dashboard: Dashboard): () => Id {
    const made: Id[] = [];
    return () => {
        const id = newNodeId(dashboard, made);
        made.push(id);
        return id;
    };
}

export function itemNode(id: Id, item: DashboardItem): LayoutItem {
    return { id, type: 'item', item };
}

// ---------- finding nodes ----------

export function findNode(root: LayoutNode, id: Id): LayoutNode | undefined {
    if (root.id === id) return root;
    if (root.type === 'item') return undefined;
    for (const child of root.children) {
        const found = findNode(child, id);
        if (found) return found;
    }
    return undefined;
}

// Where a node lives: in the tiled tree, or in floating entry `floatingIndex`
export function locateNode(
    dashboard: Dashboard,
    id: Id,
): { node: LayoutNode; floatingIndex?: number } | undefined {
    const tiled = findNode(dashboard.root, id);
    if (tiled) return { node: tiled };
    for (const [index, floating] of dashboard.floating.entries()) {
        const node = findNode(floating.node, id);
        if (node) return { node, floatingIndex: index };
    }
    return undefined;
}

export function parentOf(root: LayoutNode, id: Id): LayoutContainer | undefined {
    if (root.type === 'item') return undefined;
    for (const child of root.children) {
        if (child.id === id) return root;
        const found = parentOf(child, id);
        if (found) return found;
    }
    return undefined;
}

// Replace one node of a tree. The same tree comes back when the node isn't in it.
function replaceNode(
    root: LayoutNode,
    id: Id,
    replace: (node: LayoutNode) => LayoutNode,
): LayoutNode {
    if (root.id === id) return replace(root);
    if (root.type === 'item') return root;
    let changed = false;
    const children = root.children.map((child) => {
        const next = replaceNode(child, id, replace);
        if (next !== child) changed = true;
        return next;
    });
    return changed ? { ...root, children } : root;
}

function withSize<T extends LayoutNode>(node: T, size: TileSize): T {
    const copy = { ...node };
    if (size) copy.size = size;
    else delete copy.size;
    return copy;
}

// ---------- adding tiled tiles ----------

const axisOf = (edge: DropEdge): LayoutContainer['direction'] =>
    edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical';
const goesFirst = (edge: DropEdge) => edge === 'left' || edge === 'top';

// The target gives half its space to the new tile: half its weight, or half its pixels
function splitSize(size: TileSize): [TileSize, TileSize] {
    if (size?.mode === 'fixed') {
        const half = Math.floor(size.px / 2);
        return [
            { mode: 'fixed', px: size.px - half },
            { mode: 'fixed', px: half },
        ];
    }
    const weight = (size?.weight ?? 1) / 2;
    return [
        { mode: 'fill', weight },
        { mode: 'fill', weight },
    ];
}

// Put `node` on one side of the target tile (dashboards-sharing.md §1.2):
// - the target's parent already runs that way: the new tile becomes its neighbour
// - otherwise the target is wrapped in a new container running that way
// - a container that runs that way takes it as its first or last child
// - 'fill' on an empty container makes it its only child
export function dropIntoTiled(
    root: LayoutNode,
    node: LayoutNode,
    target: TiledDropTarget,
    newId: () => Id,
): LayoutNode {
    const targetNode = findNode(root, target.nodeId);
    if (!targetNode) throw new Error(`Unknown layout node "${target.nodeId}"`);
    const fresh = withSize(node, undefined);

    if (target.edge === 'fill') {
        if (targetNode.type !== 'container') throw new Error('Only a container can be filled');
        return replaceNode(root, targetNode.id, () => ({
            ...targetNode,
            children: [...targetNode.children, fresh],
        }));
    }

    const axis = axisOf(target.edge);
    const first = goesFirst(target.edge);

    // A container running the right way: first or last child
    if (targetNode.type === 'container' && targetNode.direction === axis) {
        return replaceNode(root, targetNode.id, () => ({
            ...targetNode,
            children: first ? [fresh, ...targetNode.children] : [...targetNode.children, fresh],
        }));
    }

    // A parent running the right way: neighbour, sharing the target's space
    const parent = parentOf(root, targetNode.id);
    if (parent && parent.direction === axis) {
        const [keep, give] = splitSize(targetNode.size);
        const children = parent.children.flatMap((child) => {
            if (child.id !== targetNode.id) return [child];
            const resized = withSize(child, keep);
            const added = withSize(fresh, give);
            return first ? [added, resized] : [resized, added];
        });
        return replaceNode(root, parent.id, () => ({ ...parent, children }));
    }

    // Otherwise wrap the target. The wrapper takes the target's place and size.
    const inner = withSize(targetNode, undefined);
    const wrapper: LayoutContainer = withSize(
        {
            id: newId(),
            type: 'container',
            direction: axis,
            distributeEvenly: false,
            children: first ? [fresh, inner] : [inner, fresh],
        },
        targetNode.size,
    );
    return replaceNode(root, targetNode.id, () => wrapper);
}

// Add a new tile to the tiled layout
export function addTiled(dashboard: Dashboard, item: DashboardItem, target: TiledDropTarget) {
    const newId = nodeIdMaker(dashboard);
    const node = itemNode(newId(), item);
    return { ...dashboard, root: dropIntoTiled(dashboard.root, node, target, newId) };
}

// Add a new floating tile on top of everything
export function addFloating(dashboard: Dashboard, item: DashboardItem, rect: Rect): Dashboard {
    const node = itemNode(newNodeId(dashboard), item);
    return { ...dashboard, floating: [...dashboard.floating, floatingAt(node, rect)] };
}

function floatingAt(node: LayoutNode, rect: Rect): Floating {
    return {
        node: withSize(node, undefined),
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
    };
}

// ---------- removing ----------

// Take a node out of the tiled tree. A container left empty goes too, and one left with a
// single child is replaced by that child, so nesting doesn't pile up. The root stays.
function pruneTiled(root: LayoutNode, id: Id): LayoutNode {
    if (root.type === 'item') return root;
    let changed = false;
    const children: LayoutNode[] = [];
    for (const child of root.children) {
        if (child.id === id) {
            changed = true;
            continue;
        }
        const next = pruneTiled(child, id);
        if (next !== child) changed = true;
        if (next.type === 'container' && next !== child) {
            if (next.children.length === 0) continue;
            if (next.children.length === 1) {
                // The only child takes the container's place and size
                children.push(withSize(next.children[0], next.size));
                continue;
            }
        }
        children.push(next);
    }
    return changed ? { ...root, children } : root;
}

// Take a node out of the dashboard, wherever it is. Returns the node, so it can be put
// somewhere else. The tiled root can't be taken out.
export function detachNode(
    dashboard: Dashboard,
    id: Id,
): { dashboard: Dashboard; node?: LayoutNode } {
    if (dashboard.root.id === id) return { dashboard };
    const located = locateNode(dashboard, id);
    if (!located) return { dashboard };

    if (located.floatingIndex === undefined) {
        return {
            dashboard: { ...dashboard, root: pruneTiled(dashboard.root, id) },
            node: located.node,
        };
    }

    const entry = dashboard.floating[located.floatingIndex];
    let floating: Floating[];
    if (entry.node.id === id) {
        floating = dashboard.floating.filter((_, index) => index !== located.floatingIndex);
    } else {
        // A tile inside a floating container
        const inner = pruneTiled(entry.node, id);
        const empty = inner.type === 'container' && inner.children.length === 0;
        floating = empty
            ? dashboard.floating.filter((_, index) => index !== located.floatingIndex)
            : dashboard.floating.map((f, index) =>
                  index === located.floatingIndex ? { ...f, node: inner } : f,
              );
    }
    return { dashboard: { ...dashboard, floating }, node: located.node };
}

export function removeNode(dashboard: Dashboard, id: Id): Dashboard {
    return detachNode(dashboard, id).dashboard;
}

// ---------- moving ----------

// Move a tile (tiled or floating) to a side of another tiled tile
export function moveToTiled(dashboard: Dashboard, id: Id, target: TiledDropTarget): Dashboard {
    if (target.nodeId === id) return dashboard;
    const located = locateNode(dashboard, id);
    // Dropping a container into itself
    if (!located || findNode(located.node, target.nodeId)) return dashboard;

    // Already right there: a neighbour on that side of the target in the same container
    const parent = parentOf(dashboard.root, id);
    if (parent && located.floatingIndex === undefined && target.edge !== 'fill') {
        const at = parent.children.findIndex((child) => child.id === id);
        const neighbour = goesFirst(target.edge)
            ? parent.children[at + 1]
            : parent.children[at - 1];
        if (neighbour?.id === target.nodeId && parent.direction === axisOf(target.edge)) {
            return dashboard;
        }
    }

    const { dashboard: without, node } = detachNode(dashboard, id);
    if (!node || !locateNode(without, target.nodeId)) return dashboard;
    const newId = nodeIdMaker(dashboard);
    return { ...without, root: dropIntoTiled(without.root, node, target, newId) };
}

// Float a tile at `rect`, on top of everything. A floating tile is moved instead.
export function moveToFloating(dashboard: Dashboard, id: Id, rect: Rect): Dashboard {
    const located = locateNode(dashboard, id);
    if (!located) return dashboard;
    if (
        located.floatingIndex !== undefined &&
        dashboard.floating[located.floatingIndex].node.id === id
    ) {
        return bringToFront(setFloatingRect(dashboard, id, rect), id);
    }
    const { dashboard: without, node } = detachNode(dashboard, id);
    if (!node) return dashboard;
    return { ...without, floating: [...without.floating, floatingAt(node, rect)] };
}

// New position and size of a floating tile. Pixels are whole numbers; at least 1×1.
export function setFloatingRect(dashboard: Dashboard, id: Id, rect: Rect): Dashboard {
    const index = dashboard.floating.findIndex((f) => f.node.id === id);
    if (index === -1) return dashboard;
    const current = dashboard.floating[index];
    const next = { ...current, ...floatingAt(current.node, rect), node: current.node };
    if (
        next.x === current.x &&
        next.y === current.y &&
        next.width === current.width &&
        next.height === current.height
    ) {
        return dashboard;
    }
    return { ...dashboard, floating: dashboard.floating.map((f, i) => (i === index ? next : f)) };
}

// Floating z-order: later entries draw on top
export function bringToFront(dashboard: Dashboard, id: Id): Dashboard {
    const index = dashboard.floating.findIndex((f) => f.node.id === id);
    if (index === -1 || index === dashboard.floating.length - 1) return dashboard;
    const entry = dashboard.floating[index];
    return {
        ...dashboard,
        floating: [...dashboard.floating.filter((_, i) => i !== index), entry],
    };
}

export function sendToBack(dashboard: Dashboard, id: Id): Dashboard {
    const index = dashboard.floating.findIndex((f) => f.node.id === id);
    if (index <= 0) return dashboard;
    const entry = dashboard.floating[index];
    return {
        ...dashboard,
        floating: [entry, ...dashboard.floating.filter((_, i) => i !== index)],
    };
}

// ---------- resizing tiled tiles ----------

const roundWeight = (weight: number) => Math.max(0.0001, Math.round(weight * 10000) / 10000);

// Move the split between child `index` and `index + 1` of a container by `delta` pixels.
// Lengths come from the solved layout. Fixed tiles get new pixels; fill tiles new weights,
// worked out so the split lands exactly under the pointer. Neither side goes under its
// minimum. Resizing a container that distributes evenly turns that off.
export function resizeSplit(
    dashboard: Dashboard,
    layout: SolvedLayout,
    containerId: Id,
    index: number,
    delta: number,
): Dashboard {
    const located = locateNode(dashboard, containerId);
    const solved = layout.containers.find((c) => c.nodeId === containerId);
    if (!located || located.node.type !== 'container' || !solved) return dashboard;
    const container = located.node;
    const a = container.children[index];
    const b = container.children[index + 1];
    if (!a || !b) return dashboard;

    const horizontal = container.direction === 'horizontal';
    const lengths = solved.children.map((child) => child.length);
    const minOf = (node: LayoutNode) => {
        const min = minNodeSize(node);
        return horizontal ? min.width : min.height;
    };
    // Keep both sides at or above their minimum
    const lowest = minOf(a) - lengths[index];
    const highest = lengths[index + 1] - minOf(b);
    const step = Math.round(Math.min(highest, Math.max(lowest, delta)));
    if (step === 0 || lowest > highest) return dashboard;

    const next = [...lengths];
    next[index] += step;
    next[index + 1] -= step;

    let children: LayoutNode[];
    if (container.distributeEvenly) {
        // Every child becomes a fill tile weighted by its length
        const mean = next.reduce((sum, length) => sum + length, 0) / next.length || 1;
        children = container.children.map((child, i) =>
            withSize(child, { mode: 'fill', weight: roundWeight(next[i] / mean) }),
        );
    } else {
        // Pixels per unit of weight stay the same, so the other fill tiles don't move
        let fillLength = 0;
        let fillWeight = 0;
        container.children.forEach((child, i) => {
            if (child.size?.mode === 'fixed') return;
            fillLength += lengths[i];
            fillWeight += child.size?.weight ?? 1;
        });
        const perWeight = fillLength > 0 && fillWeight > 0 ? fillLength / fillWeight : 1;
        children = container.children.map((child, i) => {
            if (i !== index && i !== index + 1) return child;
            if (child.size?.mode === 'fixed')
                return withSize(child, { mode: 'fixed', px: next[i] });
            return withSize(child, { mode: 'fill', weight: roundWeight(next[i] / perWeight) });
        });
    }

    const updated: LayoutContainer = { ...container, distributeEvenly: false, children };
    return replaceAnywhere(dashboard, containerId, () => updated);
}

// Replace a node in the tiled tree or inside a floating entry
function replaceAnywhere(
    dashboard: Dashboard,
    id: Id,
    replace: (node: LayoutNode) => LayoutNode,
): Dashboard {
    const root = replaceNode(dashboard.root, id, replace);
    if (root !== dashboard.root) return { ...dashboard, root };
    let changed = false;
    const floating = dashboard.floating.map((f) => {
        const node = replaceNode(f.node, id, replace);
        if (node === f.node) return f;
        changed = true;
        return { ...f, node };
    });
    return changed ? { ...dashboard, floating } : dashboard;
}

// ---------- tile settings ----------

// Change what a tile shows (the text of a text tile, a sheet's title, ...)
export function updateItem(
    dashboard: Dashboard,
    id: Id,
    update: (item: DashboardItem) => DashboardItem,
): Dashboard {
    return replaceAnywhere(dashboard, id, (node) => {
        if (node.type !== 'item') return node;
        const item = update(node.item);
        return item === node.item ? node : { ...node, item };
    });
}

// Fixed pixels or a fill weight along the parent's direction; undefined is fill weight 1
export function setTileSize(dashboard: Dashboard, id: Id, size: TileSize): Dashboard {
    return replaceAnywhere(dashboard, id, (node) => {
        const same =
            node.size?.mode === size?.mode &&
            JSON.stringify(node.size ?? null) === JSON.stringify(size ?? null);
        return same ? node : withSize(node, size);
    });
}

export function setDistributeEvenly(dashboard: Dashboard, id: Id, evenly: boolean): Dashboard {
    return replaceAnywhere(dashboard, id, (node) =>
        node.type === 'container' && node.distributeEvenly !== evenly
            ? { ...node, distributeEvenly: evenly }
            : node,
    );
}

export function setDashboardSize(dashboard: Dashboard, size: DashboardSize): Dashboard {
    return JSON.stringify(size) === JSON.stringify(dashboard.size)
        ? dashboard
        : { ...dashboard, size };
}
