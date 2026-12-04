// Example workbooks: every worked example from docs/recon/vizql.md §5 plus one dashboard.
// Each one passes the schema and validate() (see examples.test.ts).
import { chartExamples, type Example } from './charts.ts';
import { dashboardExample } from './dashboard.ts';

export type { Example } from './charts.ts';
export { ordersDataSource } from './orders.ts';

export const examples: Example[] = [...chartExamples, dashboardExample];
