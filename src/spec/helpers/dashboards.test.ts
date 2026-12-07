import { examples } from '../examples/index.ts';
import { blankWorkbook, deepFreeze, expectValid, sheetOf } from '../testing.ts';
import {
    addAction,
    addDashboard,
    removeAction,
    removeActionFilters,
    removeDashboardItems,
    type NewAction,
} from './dashboards.ts';
import { addSheet } from './workbook.ts';

const dashboardWorkbook = () => deepFreeze(examples.find((e) => e.id === 'dashboard')!.workbook);

describe('addDashboard', () => {
    it('adds an empty dashboard to the tab order', () => {
        const wb = addDashboard(blankWorkbook());
        expect(wb.order).toEqual(['sheet1', 'dashboard1']);
        expect(wb.dashboards[0]).toMatchObject({
            id: 'dashboard1',
            name: 'Dashboard 1',
            size: { mode: 'automatic' },
            floating: [],
            actions: [],
        });
        expectValid(wb);
    });

    it('refuses an id a sheet already uses', () => {
        expect(() => addDashboard(blankWorkbook(), { id: 'sheet1' })).toThrow('already used');
    });
});

describe('addAction and removeAction', () => {
    it('adds a filter action and removes it with the filters it wrote', () => {
        let wb = addSheet(blankWorkbook(), { dataSourceId: 'orders' });
        wb = addDashboard(wb);
        wb = addAction(wb, 'dashboard1', {
            kind: 'filter',
            name: 'Filter',
            sources: ['sheet1'],
            targets: ['sheet2'],
            runOn: 'select',
            singleSelectOnly: false,
            fields: { mode: 'all' },
            onClear: 'showAll',
        });
        expect(wb.dashboards[0].actions[0].id).toBe('action1');
        expectValid(wb);

        const filtered = dashboardWorkbook();
        const after = removeAction(filtered, 'dashboard1', 'action1');
        expect(after.dashboards[0].actions.map((a) => a.id)).toEqual(['action2']);
        expect(sheetOf(after, 'sheet2').filters).toEqual([]);
        expectValid(after);
    });

    it('refuses unknown dashboards, actions and taken ids', () => {
        const wb = dashboardWorkbook();
        const action: NewAction = {
            kind: 'goToSheet',
            name: 'Go',
            sources: ['sheet1'],
            runOn: 'menu',
            target: 'sheet2',
        };
        expect(() => addAction(wb, 'nope', action)).toThrow('Unknown dashboard');
        expect(() => addAction(wb, 'dashboard1', { ...action, id: 'n3' })).toThrow('already used');
        expect(() => removeAction(wb, 'dashboard1', 'nope')).toThrow('Unknown action');
    });
});

describe('removeActionFilters', () => {
    it('returns the same workbook when no filter came from those actions', () => {
        const wb = dashboardWorkbook();
        expect(removeActionFilters(wb, 'action2')).toBe(wb);
        expect(sheetOf(removeActionFilters(wb, 'action1'), 'sheet2').filters).toEqual([]);
    });
});

describe('removeDashboardItems', () => {
    it('removes tiles, prunes empty containers and keeps the root', () => {
        const wb = dashboardWorkbook();
        const after = removeDashboardItems(
            wb,
            (item) => item.kind === 'sheet' && item.sheetId !== 'sheet3',
        );
        const root = after.dashboards[0].root;
        // Container n2 held only the two removed sheets, so it is gone
        const sheets = root.type === 'container' ? root.children[1] : undefined;
        expect(sheets?.type === 'container' && sheets.children.map((c) => c.id)).toEqual(['n5']);
        expect(after.dashboards[0].floating).toBe(wb.dashboards[0].floating);

        const empty = removeDashboardItems(wb, () => true);
        expect(empty.dashboards[0].root).toMatchObject({
            id: 'n0',
            type: 'container',
            children: [],
        });
        expect(empty.dashboards[0].floating).toEqual([]);
    });

    it('returns the same workbook when nothing matches', () => {
        const wb = dashboardWorkbook();
        expect(removeDashboardItems(wb, () => false)).toBe(wb);
    });
});
