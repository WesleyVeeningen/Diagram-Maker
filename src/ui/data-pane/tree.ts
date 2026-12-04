// Pure helpers for the data pane tree and the header drill: which fields sit in which
// hierarchy folder, and which pill draws each header depth.
import {
    resolvePill,
    type DataSource,
    type Field,
    type Hierarchy,
    type Pill,
    type Sheet,
} from '../../spec/index.ts';

export type TreeItem =
    { kind: 'field'; field: Field } | { kind: 'hierarchy'; hierarchy: Hierarchy; fields: Field[] };

// Hierarchies sit where their first level would be. Fields not shown (hidden, filtered by
// the search) leave the hierarchy out when none of its levels is shown.
export function treeItems(fields: Field[], dataSource: DataSource): TreeItem[] {
    const shown = new Map(fields.map((field) => [field.id, field]));
    const placed = new Set<string>();
    const items: TreeItem[] = [];
    for (const field of fields) {
        if (placed.has(field.id)) continue;
        const hierarchy = dataSource.hierarchies.find((h) => h.levels.includes(field.id));
        if (!hierarchy) {
            items.push({ kind: 'field', field });
            continue;
        }
        const levels = hierarchy.levels
            .map((id) => shown.get(id))
            .filter((f): f is Field => f !== undefined);
        levels.forEach((level) => placed.add(level.id));
        items.push({ kind: 'hierarchy', hierarchy, fields: levels });
    }
    return items;
}

// The pill behind each header depth of an axis
export function headerPills(sheet: Sheet, dataSource: DataSource, axis: 'row' | 'col'): Pill[] {
    const shelf = axis === 'row' ? sheet.rows : sheet.columns;
    return shelf.filter((pill) => resolvePill(pill, dataSource)?.kind === 'discrete');
}
