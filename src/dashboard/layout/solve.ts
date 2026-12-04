// The layout solver: a dashboard and the space it gets in, to one rectangle per tile.
// Pure, so the editor, the viewer (#30) and the tests all place tiles the same way.
//
// Tiled: every container splits its rectangle along its direction. Fixed tiles take their
// pixels, fill tiles share the rest by weight, nobody goes under its minimum size.
// Floating: absolute rectangles on top of the tiled layout, later ones higher up.
import type { Dashboard, DashboardItem, Id, LayoutNode } from '../../spec/index.ts';
import { canvasSize } from './size.ts';
import type { Rect, Size, SolvedContainer, SolvedLayout, SolvedZone } from './types.ts';

// The smallest a tile may get. A chart needs room for its axes, a spacer almost none.
export function minItemSize(item: DashboardItem): Size {
    switch (item.kind) {
        case 'sheet':
            return { width: 120, height: 90 };
        case 'blank':
            return { width: 8, height: 8 };
        case 'text':
        case 'navigation':
            return { width: 48, height: 28 };
        default:
            return { width: 72, height: 48 };
    }
}

// The smallest size a node fits in: children side by side along the container's direction,
// the tallest (or widest) child across it
export function minNodeSize(node: LayoutNode): Size {
    if (node.type === 'item') return minItemSize(node.item);
    const sizes = node.children.map(minNodeSize);
    const sum = (key: keyof Size) => sizes.reduce((total, size) => total + size[key], 0);
    const max = (key: keyof Size) => sizes.reduce((most, size) => Math.max(most, size[key]), 0);
    return node.direction === 'horizontal'
        ? { width: sum('width'), height: max('height') }
        : { width: max('width'), height: sum('height') };
}

export interface SplitChild {
    // Minimum length along the split
    min: number;
    // Fixed pixels, or undefined for a fill tile
    fixed?: number;
    // Share of the space left for fill tiles
    weight: number;
}

// Lengths along one axis. Fixed tiles first get their pixels; when they don't leave the
// fill tiles their minimum, they give up space down to their own minimum. Fill tiles then
// share what is left by weight. A share under a tile's minimum freezes that tile at its
// minimum and the rest is shared again. When even the minimums don't fit, every tile gets
// its minimum and the row overflows (and is clipped).
export function splitLength(total: number, children: SplitChild[], evenly = false): number[] {
    const lengths = children.map(() => 0);
    // Distribute evenly: every tile is a fill tile of the same weight
    const parts = evenly
        ? children.map((child) => ({ ...child, fixed: undefined, weight: 1 }))
        : children;

    // Fixed tiles: their pixels, squeezed toward their minimum when the fill tiles need room
    const fixed = parts.flatMap((child, index) =>
        child.fixed === undefined ? [] : [{ index, want: Math.max(child.fixed, child.min) }],
    );
    const fillMin = parts.reduce(
        (sum, child) => sum + (child.fixed === undefined ? child.min : 0),
        0,
    );
    const fixedWant = fixed.reduce((sum, f) => sum + f.want, 0);
    const fixedRoom = Math.max(0, total - fillMin);
    if (fixedWant > fixedRoom) {
        const fixedMin = fixed.reduce((sum, f) => sum + parts[f.index].min, 0);
        const excess = fixedWant - fixedMin;
        // Share of every fixed tile's extra pixels that still fits
        const keep = excess > 0 ? Math.max(0, fixedRoom - fixedMin) / excess : 0;
        for (const f of fixed) {
            const min = parts[f.index].min;
            lengths[f.index] = min + (f.want - min) * keep;
        }
    } else {
        for (const f of fixed) lengths[f.index] = f.want;
    }

    // Fill tiles: share the rest by weight, freezing the ones that would go under their min
    let open = parts.flatMap((child, index) => (child.fixed === undefined ? [index] : []));
    let left = total - fixed.reduce((sum, f) => sum + lengths[f.index], 0);
    for (;;) {
        const weight = open.reduce((sum, index) => sum + parts[index].weight, 0);
        const tooSmall = open.filter(
            (index) => (Math.max(0, left) * parts[index].weight) / weight < parts[index].min,
        );
        if (tooSmall.length === 0) {
            for (const index of open) {
                lengths[index] = (Math.max(0, left) * parts[index].weight) / weight;
            }
            return lengths;
        }
        for (const index of tooSmall) {
            lengths[index] = parts[index].min;
            left -= parts[index].min;
        }
        open = open.filter((index) => !tooSmall.includes(index));
    }
}

interface Place {
    z: number;
    floating: boolean;
    depth: number;
    parentId?: Id;
}

// Solve one node into `rect`, adding its zones and containers to the lists
function solveNode(
    node: LayoutNode,
    rect: Rect,
    place: Place,
    zones: SolvedZone[],
    containers: SolvedContainer[],
) {
    if (node.type === 'item') {
        zones.push({ nodeId: node.id, item: node.item, rect, ...place });
        return;
    }

    const horizontal = node.direction === 'horizontal';
    const total = horizontal ? rect.width : rect.height;
    const start = horizontal ? rect.x : rect.y;
    const lengths = splitLength(
        total,
        node.children.map((child) => {
            const min = minNodeSize(child);
            return {
                min: horizontal ? min.width : min.height,
                fixed: child.size?.mode === 'fixed' ? child.size.px : undefined,
                weight: child.size?.mode === 'fill' ? child.size.weight : 1,
            };
        }),
        node.distributeEvenly,
    );

    // Round the edges, not the lengths, so tiles meet without gaps and the last one ends
    // exactly on the container's edge (unless the minimums overflow it)
    const edges = [start];
    let sum = 0;
    for (const length of lengths) {
        sum += length;
        edges.push(Math.round(start + sum));
    }

    const solved: SolvedContainer = {
        nodeId: node.id,
        direction: node.direction,
        rect,
        z: place.z,
        floating: place.floating,
        depth: place.depth,
        parentId: place.parentId,
        children: node.children.map((child, index) => ({
            nodeId: child.id,
            length: edges[index + 1] - edges[index],
        })),
    };
    containers.push(solved);

    node.children.forEach((child, index) => {
        const from = edges[index];
        const length = edges[index + 1] - from;
        const childRect = horizontal
            ? { x: from, y: rect.y, width: length, height: rect.height }
            : { x: rect.x, y: from, width: rect.width, height: length };
        solveNode(
            child,
            childRect,
            { ...place, depth: place.depth + 1, parentId: node.id },
            zones,
            containers,
        );
    });
}

// The whole dashboard in a viewport (the space the editor or viewer gives it)
export function solveLayout(dashboard: Dashboard, viewport: Size): SolvedLayout {
    const canvas = canvasSize(dashboard.size, viewport, minNodeSize(dashboard.root));
    const zones: SolvedZone[] = [];
    const containers: SolvedContainer[] = [];

    solveNode(
        dashboard.root,
        { x: 0, y: 0, ...canvas },
        { z: 0, floating: false, depth: 0 },
        zones,
        containers,
    );

    dashboard.floating.forEach((floating, index) => {
        if (floating.hidden) return;
        const rect = {
            x: floating.x,
            y: floating.y,
            width: floating.width,
            height: floating.height,
        };
        solveNode(
            floating.node,
            rect,
            { z: index + 1, floating: true, depth: 0 },
            zones,
            containers,
        );
    });

    return { canvas, zones, containers };
}

export function zoneOf(layout: SolvedLayout, nodeId: Id): SolvedZone | undefined {
    return layout.zones.find((zone) => zone.nodeId === nodeId);
}

// The rectangle of any solved node, tile or container
export function rectOf(layout: SolvedLayout, nodeId: Id): Rect | undefined {
    return (
        zoneOf(layout, nodeId)?.rect ??
        layout.containers.find((container) => container.nodeId === nodeId)?.rect
    );
}
