// Small builders for the layout tests
import type {
    Dashboard,
    DashboardItem,
    LayoutContainer,
    LayoutItem,
    LayoutNode,
} from '../../spec/index.ts';

export const sheetItem = (sheetId: string): DashboardItem => ({
    kind: 'sheet',
    sheetId,
    fit: 'entire',
    showTitle: true,
});

export const tile = (id: string, size?: LayoutItem['size'], item = sheetItem(id)): LayoutItem =>
    size ? { id, type: 'item', item, size } : { id, type: 'item', item };

export const box = (
    id: string,
    direction: LayoutContainer['direction'],
    children: LayoutNode[],
    extra: Partial<LayoutContainer> = {},
): LayoutContainer => ({
    id,
    type: 'container',
    direction,
    distributeEvenly: false,
    children,
    ...extra,
});

export function dashboard(root: LayoutNode, extra: Partial<Dashboard> = {}): Dashboard {
    return {
        id: 'dashboard1',
        name: 'Dashboard 1',
        size: { mode: 'automatic' },
        root,
        floating: [],
        actions: [],
        ...extra,
    };
}
