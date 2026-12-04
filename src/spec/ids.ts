// Deterministic ids, so helpers stay pure (no randomness) and tests can predict them.
import type { Id } from './common.ts';
import type { Dashboard, LayoutNode } from './dashboard.ts';
import { sheetPills } from './resolve.ts';
import type { Sheet } from './sheet.ts';

// The prefix followed by one more than the highest number already used with that prefix.
// nextId('p', ['p1', 'p4', 'f2']) -> 'p5'
export function nextId(prefix: string, taken: Iterable<Id>): Id {
    let highest = 0;
    for (const id of taken) {
        if (!id.startsWith(prefix)) continue;
        const rest = id.slice(prefix.length);
        if (/^\d+$/.test(rest)) highest = Math.max(highest, Number(rest));
    }
    return `${prefix}${highest + 1}`;
}

// Ids that live inside a sheet: pills, layers, filters and analytics items
export function sheetIds(sheet: Sheet): Id[] {
    return [
        ...sheetPills(sheet).map((located) => located.pill.id),
        ...sheet.layers.map((layer) => layer.id),
        ...sheet.filters.map((filter) => filter.id),
        ...sheet.analytics.map((item) => item.id),
    ];
}

function layoutIds(node: LayoutNode): Id[] {
    if (node.type === 'item') return [node.id];
    return [node.id, ...node.children.flatMap(layoutIds)];
}

// Ids that live inside a dashboard: layout nodes (tiled and floating) and actions
export function dashboardIds(dashboard: Dashboard): Id[] {
    return [
        ...layoutIds(dashboard.root),
        ...dashboard.floating.flatMap((floating) => layoutIds(floating.node)),
        ...dashboard.actions.map((action) => action.id),
    ];
}
