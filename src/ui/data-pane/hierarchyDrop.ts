// Dragging a dimension onto another dimension in the data pane builds a hierarchy
// (calculations.md §9). The drag layer asks here on every move and on the drop: the data
// pane rows carry data-hierarchy-field, and the row under the pointer lights up.
import { findField, type DataSource, type Workbook } from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';
import { hierarchyDropCommand } from './commands.ts';

interface Point {
    x: number;
    y: number;
}

const ATTRIBUTE = 'data-hierarchy-field';
const OVER = 'data-hierarchy-over';

// By box, not elementFromPoint: the drag ghost sits under the pointer
function rowAt(point: Point): HTMLElement | undefined {
    for (const row of document.querySelectorAll<HTMLElement>(`[${ATTRIBUTE}]`)) {
        const box = row.getBoundingClientRect();
        const inside =
            point.x >= box.left &&
            point.x <= box.right &&
            point.y >= box.top &&
            point.y <= box.bottom;
        if (inside) return row;
    }
    return undefined;
}

// The command a field dropped at `point` runs, when it lands on another dimension
export function hierarchyDropAt(
    draggedFieldId: string,
    point: Point | null,
    workbook: Workbook,
    dataSource: DataSource | undefined,
): Command | undefined {
    if (!point || !dataSource) return undefined;
    const targetId = rowAt(point)?.getAttribute(ATTRIBUTE);
    if (!targetId || targetId === draggedFieldId) return undefined;
    const dragged = findField(dataSource, draggedFieldId);
    const target = findField(dataSource, targetId);
    if (!dragged || !target) return undefined;
    if (dragged.role !== 'dimension' || target.role !== 'dimension') return undefined;
    if (!workbook.dataSources.some((d) => d.id === dataSource.id)) return undefined;
    return hierarchyDropCommand(dataSource.id, dragged, target);
}

// Light up the row a drop would build a hierarchy on, and only that one
export function showHierarchyTarget(command: Command | undefined, point: Point | null) {
    const row = command && point ? rowAt(point) : undefined;
    for (const lit of document.querySelectorAll<HTMLElement>(`[${OVER}]`)) {
        if (lit !== row) lit.removeAttribute(OVER);
    }
    row?.setAttribute(OVER, '');
}
