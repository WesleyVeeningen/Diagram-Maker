// dashboard module: the layout engine (#27) and, later, actions (#28). No React here; the
// dashboard editor lives in src/ui/dashboard.
export * from './layout/index.ts';
export { removeDashboard, renameDashboard, updateDashboardIn } from './workbook.ts';
