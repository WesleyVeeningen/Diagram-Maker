// dashboard module: the layout engine (#27). Actions (#28) have their own entry point,
// ./actions/index.ts. No React here; the dashboard editor lives in src/ui/dashboard.
export * from './layout/index.ts';
export { removeDashboard, renameDashboard, updateDashboardIn } from './workbook.ts';
