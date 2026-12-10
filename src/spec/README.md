# src/spec: the worksheet spec

The shared JSON contract ([#11](https://github.com/WesleyVeeningen/Diagram-Maker/issues/11)). Every module codes against it, and every user action is a change to it, which is what gives undo, save and share for free. A `.dmw` file is one `Workbook` as JSON.

The spec holds what the user did that should survive save, undo and share. It holds **no** query results, selection, hover, scroll position or undo history (those live in `src/ui/store`).

## What's here

| File                                    | What it holds                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| `common.ts`                             | Ids, values, data types, aggregations, date options, `DimRef`, conditions, Top N             |
| `dataSource.ts`                         | Data source, connection, transforms, fields (column, calc, group, bin, set), hierarchies     |
| `sheet.ts`                              | Pills, shelves, Marks cards (layers), sorts, totals, options                                 |
| `filters.ts`                            | Sheet filters (with their stage) and data source filters                                     |
| `tableCalc.ts`                          | Quick table calcs and "compute using"                                                        |
| `analytics.ts`                          | Reference lines, bands, distributions, box plots, trend lines, forecasts, clusters           |
| `dashboard.ts`                          | Size, tiled layout tree, floating items, actions, device layouts                             |
| `story.ts`                              | Stories: story points and the view state each one lays over the workbook                     |
| `workbook.ts`                           | Parameters, `Workbook`, `CURRENT_VERSION`                                                    |
| `resolve.ts`                            | Lookups and the default rules (`resolvePill`), Measure Names / Measure Values                |
| `validate.ts`                           | `validate(workbook) → Diagnostic[]`: references and view rules the schema can't express      |
| `migrate.ts`                            | `migrate(raw) → Workbook` and the migration registry                                         |
| `jsonSchema.ts`, `workbook.schema.json` | The generated JSON Schema, committed                                                         |
| `helpers/`                              | Pure helpers, one per user action                                                            |
| `examples/`                             | The 13 worked examples from `docs/recon/vizql.md` §5 on the orders fixture, plus a dashboard |

Everything is exported from `index.ts`.

## The rules

- **zod is the source of truth.** Each schema gives the TypeScript type (`z.infer`), runtime validation when a file is opened, and the JSON Schema. Never hand-write a type that the schema already defines.
- **Strict objects.** Unknown keys are rejected, so typos and crafted extras fail loudly (risk R7).
- **Ids, not names.** Everything points at stable ids. Renaming a field or sheet never touches anything else. Formulas are the exception: they refer to fields by name, like `[Profit]`, and `src/calc` resolves them.
- **Id scopes.** Sheets, dashboards and stories share one namespace (the tab order). Data sources and parameters have their own. Field ids are unique per data source and can't start with `$` (`$measure_names` and `$measure_values` are reserved). Pills, layers, filters and analytics items are unique per sheet. Layout nodes and actions are unique per dashboard. Story points are unique per story.
- **Derived things are never stored.** The table algebra comes from the ordered shelves (`src/compiler`), the calc AST from the formula (`src/calc`), and the Table/Pane/Cell addressing from the layout.
- **Defaults live in one place.** A pill only stores what differs from its field: `resolvePill` fills in role, kind and aggregation. Use it rather than re-implementing the fallbacks.

## How the Tableau concepts map

- **Field**: four separate properties, `dataType`, `role`, `kind`, `defaultAggregation` (data-and-fields.md §4). Strings and booleans can't be continuous unless they are counted. A calc that aggregates itself (`SUM([Profit]) / SUM([Sales])`) has aggregation `agg`.
- **Pill**: a field on a shelf. Per-pill settings live on the pill and move with it: aggregation, date part or truncation, quick table calc, sort, hidden members, subtotals, dual axis.
- **Dates**: `date: { mode: 'part' }` is a discrete date part, `{ mode: 'trunc' }` a continuous date value, `{ mode: 'exact' }` the raw value. The Discrete/Continuous switch on a date pill flips between them.
- **Marks cards**: `layers[0]` is the card every measure uses. A layer with `pillId` is the whole card for that one Rows/Columns measure. Dual axis = a pill with `dualAxis` on the measure right after another continuous pill, usually with its own layer.
- **Measure Names / Measure Values**: pills with field `$measure_names` / `$measure_values`. The measures behind Measure Values are the sheet's `measureValues` shelf.
- **Filters**: the `stage` says where a sheet filter runs in the order of operations (filters-analytics.md §1): `context` (3), `dimension` (5, also "All values" filters on a measure), `measure` (7, needs `aggregation`), `tableCalc` (9). "Add to context" only changes the stage. Extract (1) and data source (2) filters live on the data source. A dashboard filter action writes a `tuples` filter with `origin.actionId`.
- **Table calc addressing**: Table/Pane/Cell stay relative to the layout. Specific Dimensions is stored by value (`DimRef`: field plus date option), so it survives moving pills, like Tableau stores it.
- **Stories**: `stories` (left out when there are none) with their ids in `order`. A story point shows a sheet or dashboard (never a story) and keeps only what differs from the workbook: per sheet a filter patch (filters set by id, filters removed), parameter values, set members picked by set actions, and highlight-action matches. So editing a sheet still changes every point that shows it. A point whose sheet was deleted stays, and `validate()` warns about it. The editor and player live in `src/stories`.
- **Sets, groups, bins** are fields on the data source with a typed definition. **Parameters** are workbook-wide and single-valued. **Hierarchies** are ordered field lists; drilling inserts or removes pills.

## Helpers

Every user action is a pure helper in `helpers/`: it takes a `Workbook` and returns a new one. Unchanged parts are shared, and a helper that changes nothing returns the very same object, so the undo stack can skip no-op commands.

```ts
let wb = addSheet(createWorkbook(), { dataSourceId: 'orders' }); // after addDataSource
wb = addFieldToShelf(wb, 'sheet1', 'category', { shelf: 'columns' });
wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'marks', encoding: 'color' });
wb = setAggregation(wb, 'sheet1', 'p2', 'avg');
```

- New ids are deterministic (`p1`, `p2`, … via `nextId`), and any creator takes an explicit `id` too. Helpers stay pure: no randomness, no clock.
- Helpers throw `SpecError` for unknown ids or actions that don't apply (programming errors the UI should have prevented). View rules like "Shape takes discrete pills only" are for `canDrop` in `src/ui` and for `validate()`.
- Removing something removes what points at it: a removed filter takes its filter cards, a removed sheet its tiles, legends, actions and the filters those actions wrote.

## Versions and migrations

`CURRENT_VERSION` is 1. `migrate(raw)` reads `version` (missing means 0), runs registered migrations one version at a time, then parses with the schema. A v1 file opens as is. `src/workbook` (#18) calls it on open, then `validate()`.

Stories (#77) were added as an optional key, so files with and without them are both version 1.

Filters and set definitions are kept in more than one place: on sheets and set fields, and in the state of story points. A migration that changes their shape does so in its `filter` or `setDefinition` hook rather than in `up`, and `migrate` runs the hook on every `Filter` and `SetDefinition` in the file. Data source filters are a different shape: when a change to a condition reaches them too, `up` lifts them.

## Changing the spec

The spec is the contract for seven parallel modules, so changes go through a PR on this folder (never a local copy in another module).

1. Change the zod schema. Prefer **additive** changes: a new optional key or a new union member. Old files stay valid, so no version bump is needed.
2. A change that makes old files invalid (renaming or removing a key, changing a shape) needs:
   - `CURRENT_VERSION` + 1 in `workbook.ts`,
   - a `Migration` from the old version in `migrations` (`migrate.ts`), working on raw JSON, with a test that opens an old file. A change to `Filter` or `SetDefinition` goes in the migration's `filter` / `setDefinition` hook, so story points are lifted too,
   - never an edit to a migration that already shipped.
3. Add or update a helper for every new user action, with unit tests.
4. Add the rule to `validate()` when the schema can't express it.
5. Regenerate the JSON Schema: `UPDATE_SPEC_SCHEMA=1 pnpm vitest run src/spec/jsonSchema.test.ts`. The test fails while the committed file is stale.
6. Keep the examples passing, and add one when the change adds a new kind of chart.

The Mac app (`mac/`) reads the same files, so a spec change also has these three steps (docs/mac/architecture.md §5.5):

7. Change the Swift model in the same PR (`mac/Sources/DMSpec`), and port the new rule, helper or example to its Swift twin (`Validate`, `Migrate`, `Helpers`, `Examples`).
8. Add or extend a corpus file that uses the change, run `pnpm golden`, and bump `mac/Tests/DMSpecTests/schema.lock`.
9. A breaking change adds its migration to both registries (`migrate.ts` and `mac/Sources/DMSpec/Migrate`), and an old file to `fixtures/spec/migrations/`.

## Left out on purpose (for now)

- **Logical tables and relationships**: v1 has one table per data source. Column fields already carry an optional `table`, so relationships can be added without a breaking change.
- **Multi-field sets** (a set over Region × Category) and **Add/Remove set actions** (they make a set depend on click history).
- **Blending** between data sources.
