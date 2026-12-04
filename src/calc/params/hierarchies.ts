// Hierarchies and drill down / up (calculations.md §9). A hierarchy is spec only: an ordered
// list of fields on the data source. Drilling is a sheet change made by the spec helpers
// drillDown / drillUp (src/spec/helpers/shelves.ts): down adds the next level right after the
// pill, up removes the deeper levels after it. Dates drill through YEAR → QUARTER → MONTH →
// DAY without a hierarchy of their own.
//
// This file decides which control a pill or header shows, and builds hierarchies the way the
// data pane does: drop a field onto another one.
import {
    drillDown,
    drillUp,
    findSheet,
    SpecError,
    type DataSource,
    type Hierarchy,
    type Id,
    type Workbook,
} from '../../spec/index.ts';

// '+' when the next level can be added, '−' when it is already there, none otherwise
export type DrillControl = 'down' | 'up' | undefined;

function tryChange(change: () => Workbook, workbook: Workbook): boolean {
    try {
        return change() !== workbook;
    } catch (error) {
        if (error instanceof SpecError) return false;
        throw error;
    }
}

export function drillControl(workbook: Workbook, sheetId: Id, pillId: Id): DrillControl {
    const sheet = findSheet(workbook, sheetId);
    if (!sheet) return undefined;
    if (tryChange(() => drillUp(workbook, sheetId, pillId), workbook)) return 'up';
    if (tryChange(() => drillDown(workbook, sheetId, pillId), workbook)) return 'down';
    return undefined;
}

// The workbook after a drill in the direction the control shows
export function drill(workbook: Workbook, sheetId: Id, pillId: Id): Workbook {
    const control = drillControl(workbook, sheetId, pillId);
    if (control === 'up') return drillUp(workbook, sheetId, pillId);
    if (control === 'down') return drillDown(workbook, sheetId, pillId);
    return workbook;
}

export function hierarchyOf(dataSource: DataSource, fieldId: Id): Hierarchy | undefined {
    return dataSource.hierarchies.find((hierarchy) => hierarchy.levels.includes(fieldId));
}

function nextHierarchyId(dataSource: DataSource): Id {
    const taken = new Set(dataSource.hierarchies.map((hierarchy) => hierarchy.id));
    let n = 1;
    while (taken.has(`h${n}`)) n++;
    return `h${n}`;
}

function withHierarchies(
    workbook: Workbook,
    dataSourceId: Id,
    update: (hierarchies: Hierarchy[]) => Hierarchy[],
): Workbook {
    const dataSources = workbook.dataSources.map((dataSource) =>
        dataSource.id === dataSourceId
            ? { ...dataSource, hierarchies: update(dataSource.hierarchies) }
            : dataSource,
    );
    return { ...workbook, dataSources };
}

// Take a field out of whatever hierarchy holds it. A hierarchy left with one level is gone.
function without(hierarchies: Hierarchy[], fieldId: Id): Hierarchy[] {
    return hierarchies
        .map((hierarchy) => ({
            ...hierarchy,
            levels: hierarchy.levels.filter((level) => level !== fieldId),
        }))
        .filter((hierarchy) => hierarchy.levels.length >= 2);
}

// Drop `dragged` onto `target` in the data pane. When `target` is in a hierarchy, `dragged`
// joins it right below `target`. Otherwise the two make a new hierarchy, target on top.
// A field is in at most one hierarchy, so `dragged` leaves its old one.
export function dropOnField(
    workbook: Workbook,
    dataSourceId: Id,
    dragged: Id,
    target: Id,
    name?: string,
): Workbook {
    const dataSource = workbook.dataSources.find((d) => d.id === dataSourceId);
    if (!dataSource) throw new SpecError(`Unknown data source "${dataSourceId}"`);
    if (dragged === target) return workbook;
    for (const id of [dragged, target]) {
        if (!dataSource.fields.some((field) => field.id === id)) {
            throw new SpecError(`Unknown field "${id}"`);
        }
    }

    const existing = hierarchyOf(dataSource, target);
    if (existing) {
        const at = existing.levels.indexOf(target);
        if (existing.levels[at + 1] === dragged) return workbook;
        return withHierarchies(workbook, dataSourceId, (hierarchies) => {
            const rest = without(hierarchies, dragged);
            return rest.map((hierarchy) => {
                if (!hierarchy.levels.includes(target)) return hierarchy;
                const levels = [...hierarchy.levels];
                levels.splice(levels.indexOf(target) + 1, 0, dragged);
                return { ...hierarchy, levels };
            });
        });
    }

    const targetName = dataSource.fields.find((field) => field.id === target)!.name;
    const hierarchy: Hierarchy = {
        id: nextHierarchyId(dataSource),
        name: name?.trim() || `${targetName}, Hierarchy`,
        levels: [target, dragged],
    };
    return withHierarchies(workbook, dataSourceId, (hierarchies) => [
        ...without(hierarchies, dragged),
        hierarchy,
    ]);
}

export function removeFromHierarchy(workbook: Workbook, dataSourceId: Id, fieldId: Id): Workbook {
    const dataSource = workbook.dataSources.find((d) => d.id === dataSourceId);
    if (!dataSource || !hierarchyOf(dataSource, fieldId)) return workbook;
    return withHierarchies(workbook, dataSourceId, (hierarchies) => without(hierarchies, fieldId));
}

export function renameHierarchy(
    workbook: Workbook,
    dataSourceId: Id,
    hierarchyId: Id,
    name: string,
): Workbook {
    if (!name.trim()) throw new SpecError('A hierarchy name cannot be empty');
    return withHierarchies(workbook, dataSourceId, (hierarchies) =>
        hierarchies.map((hierarchy) =>
            hierarchy.id === hierarchyId ? { ...hierarchy, name: name.trim() } : hierarchy,
        ),
    );
}

export function removeHierarchy(workbook: Workbook, dataSourceId: Id, hierarchyId: Id): Workbook {
    return withHierarchies(workbook, dataSourceId, (hierarchies) =>
        hierarchies.filter((hierarchy) => hierarchy.id !== hierarchyId),
    );
}
