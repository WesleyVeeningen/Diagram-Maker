import { examples } from '../spec/index.ts';
import { deepFreeze, expectValid } from '../spec/testing.ts';
import { removeDashboard, renameDashboard, updateDashboardIn } from './workbook.ts';

const workbook = () => deepFreeze(examples.find((e) => e.id === 'dashboard')!.workbook);

describe('dashboard workbook edits', () => {
    it('renames a dashboard, and changes nothing for the same name', () => {
        const wb = workbook();
        expect(renameDashboard(wb, 'dashboard1', 'Overview').dashboards[0].name).toBe('Overview');
        expect(renameDashboard(wb, 'dashboard1', 'Sales overview')).toBe(wb);
        expect(() => renameDashboard(wb, 'dashboard1', ' ')).toThrow('empty');
    });

    it('removes a dashboard, its tab and the filters its actions wrote', () => {
        const wb = removeDashboard(workbook(), 'dashboard1');
        expect(wb.dashboards).toEqual([]);
        expect(wb.order).toEqual(['sheet1', 'sheet2', 'sheet3']);
        // sheet2 had a filter written by action1
        expect(wb.sheets.find((s) => s.id === 'sheet2')!.filters).toEqual([]);
        expectValid(wb);
    });

    it('returns the same workbook when an update changes nothing', () => {
        const wb = workbook();
        expect(updateDashboardIn(wb, 'dashboard1', (d) => d)).toBe(wb);
        expect(() => updateDashboardIn(wb, 'nope', (d) => d)).toThrow('Unknown dashboard');
    });
});
