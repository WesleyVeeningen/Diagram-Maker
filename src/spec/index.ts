// src/spec: the worksheet spec, the shared JSON contract every module codes against.
// See README.md in this folder.

// Schemas and types
export * from './common.ts';
export * from './tableCalc.ts';
export * from './filters.ts';
export * from './dataSource.ts';
export * from './analytics.ts';
export * from './sheet.ts';
export * from './dashboard.ts';
export * from './story.ts';
export * from './workbook.ts';

// Versioning, JSON Schema and validation
export { migrate, migrations, MigrationError, type Migration } from './migrate.ts';
export { toJSONSchema } from './jsonSchema.ts';
export { validate, type Diagnostic } from './validate.ts';

// Lookups and default rules
export * from './resolve.ts';
export { nextId, sheetIds, dashboardIds } from './ids.ts';

// Pure helpers: every user action is one of these
export { SpecError, type WithOptionalId } from './helpers/internal.ts';
export type { ShelfTarget } from './helpers/pillOps.ts';
export * from './helpers/workbook.ts';
export * from './helpers/shelves.ts';
export * from './helpers/pills.ts';
export * from './helpers/marks.ts';
export * from './helpers/filters.ts';
export * from './helpers/fields.ts';
export * from './helpers/dashboards.ts';

// Example workbooks
export { examples, ordersDataSource, type Example } from './examples/index.ts';
