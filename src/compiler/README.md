# src/compiler: our VizQL

Turns a sheet into one DuckDB query plus the structure of its pane grid, and lays out the rows that come back. Both steps are pure: no data, no clock, no randomness ([#13](https://github.com/WesleyVeeningen/Diagram-Maker/issues/13), architecture.md §4.4).

```ts
const result = compile(sheet, dataSource); // { ok, sql, paneLayout, plan, diagnostics }
if (result.ok && result.sql) {
  const rows = await engine.run(result.sql); // src/data (#12), rows keyed by column name
  const grid = assemble(result, rows, { page: 0 }); // headers, panes, axes, marks
}
```

## Files

| File            | What it does                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `compile.ts`    | `compile(sheet, dataSource)`: shelves → algebra, columns, Marks cards, pane layout, SQL                                    |
| `columns.ts`    | A pill → a query column (`d0`, `m0`, ...): field SQL, date parts, aggregation, captions                                    |
| `algebra.ts`    | Table algebra from a shelf (nest, cross, concat, dual-axis layer) and printing it                                          |
| `stages.ts`     | The CTE chain and `renderSql()`                                                                                            |
| `extensions.ts` | One function per stage that later issues own                                                                               |
| `filters/`      | Filter stages 2–9, sorting, the step 9 mask ([#21](https://github.com/WesleyVeeningen/Diagram-Maker/issues/21), see below) |
| `sql.ts`        | `quoteId`, `literal`, date parts and truncations, aggregates                                                               |
| `assemble.ts`   | `assemble(compiled, rows)`: post steps, pages, header tuples and trees, panes, axes                                        |
| `types.ts`      | The public shapes                                                                                                          |
| `*.test.ts`     | Unit tests. `examples.test.ts` has every vizql.md example, `duckdb.test.ts` runs the SQL for real                          |

## How a sheet compiles

1. **Shelves.** Rows and Columns must be `discrete pills, then continuous pills`. Discrete pills become header levels (nested, or crossed with Show Empty). Each continuous pill is an axis slot (concatenated); a pill with `dualAxis` joins the slot before it. A discrete pill after a continuous one is an error, not a guess (risk R1).
2. **Columns.** Every pill becomes a query column. Dimensions are `d0, d1, ...` and go in the `GROUP BY`; measures are `m0, m1, ...`, aggregated. Pills that ask for the same thing share a column. A dimension on Tooltip is `ATTR()` and doesn't split marks. Measure Names and Measure Values become `$measure_names` / `$measure_values` after the unpivot in `assemble`.
3. **Marks cards.** One `LayerLayout` per card that draws something, with its resolved mark type, stacking and encodings.
4. **SQL.** The CTE chain below, ordered by pages, row headers, column headers, then the other dimensions, nulls last.

## The CTE chain and where later issues plug in

```
source → dsf → ctx → step 4 CTEs → rows → dimf → step 6 CTEs → marks
```

Stages with nothing in them are left out, so a simple sheet is just `WITH marks AS (...) SELECT * FROM marks`. Each issue fills its own stage in `QueryStages` (see `stages.ts`) by replacing the body of its function in `extensions.ts`, and never reorders the chain. `relationBefore(stages, stage)` gives the name a stage reads from.

| Stage                       | `QueryStages` field                                         | Function in `extensions.ts`                     | Owner    |
| --------------------------- | ----------------------------------------------------------- | ----------------------------------------------- | -------- |
| 2 data source filters       | `dataSourceFilters`                                         | `addDataSourceFilters`                          | #21      |
| 3, 5, 7 sheet filters       | `contextFilters`, `dimensionFilters`, marks.`having`        | `addSheetFilters`                               | #21      |
| 4 Top N, condition filters  | `fixed`                                                     | `addFixedStage`                                 | #21      |
| sort by field               | `viewLod` (CTE only), marks.`select`                        | `addSorts`                                      | #21      |
| 9 table calc filters        | `post` steps                                                | `addTableCalcFilters`                           | #21      |
| 4 computed sets (runs last) | `fixed`: CTE `"$set_<id>"`, first in the stage              | `addSetCtes`                                    | #25      |
| row-level calcs             | `rowColumns`, `rowJoins`                                    | `addRowCalcs` (done)                            | #22      |
| 4 FIXED                     | `fixed`: CTE `lod_<hash>`, `LEFT JOIN`ed through `rowJoins` | `addRowCalcs` → `addFixedLods` (`src/calc/lod`) | #24      |
| 6 INCLUDE / EXCLUDE         | `viewLod` CTEs, looked up per mark in marks.`select`        | `addViewLod` → `addViewLods` (`src/calc/lod`)   | #24      |
| 8 table calcs               | `post` steps                                                | `addTableCalcs`                                 | #23      |
| 8 totals                    | a totals query, `post` steps                                | `addTotals`                                     | #29      |
| calc, group, set, bin field | `fieldSql()`, `compileCalc()`, `setEnv()` in `columns.ts`   | (done)                                          | #22, #25 |

Until then those functions report what the sheet needs as an error diagnostic, so a view never shows unfiltered or uncalculated numbers as if they were right. Totals are a warning: leaving them out doesn't change any mark.

## Filters and sorting (`filters/`, #21)

Every filter goes to the step of [docs/recon/filters-analytics.md §1](../../docs/recon/filters-analytics.md) its stage says (architecture.md §6):

| Step | Filter                                                            | Becomes                                                                |
| ---- | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1    | extract filters                                                   | `extractFilterPredicates(dataSource)`: WHERE predicates for `src/data` |
| 2    | data source filters                                               | `WHERE` in `dsf`                                                       |
| 3    | `stage: 'context'`                                                | `WHERE` in `ctx`. A Top N in context is a subquery over `dsf`          |
| 4    | dimension filter with Top N, a condition, or an aggregate formula | CTE `filter_<i>` over `ctx` with the members that pass                 |
| 5    | `stage: 'dimension'` (and measures on "All values")               | `WHERE` in `dimf`; step 4 filters as `EXISTS` on their CTE (null-safe) |
| 7    | `stage: 'measure'`                                                | `HAVING` on the marks                                                  |
| 9    | `stage: 'tableCalc'`                                              | a `tableCalcFilter` post step: `assemble()` drops the marks it hides   |

- **Conditions.** List (null is a member; an excluded list keeps nulls), range (inclusive, `includeNull`), special, wildcard (case-insensitive `ILIKE`, `%` `_` `\` matched as text), relative date, Top N (ties go to the member that sorts first), compare, formula, tuples (exact combinations, for filter actions). Parameters are read from `CompileOptions.parameters`.
- **Relative dates** are turned into two fixed bounds in JS from `CompileOptions.now` (or the anchor). "Last N" and "next N" include the current unit, "to date" includes the anchor's day. Weeks start on the data source's `weekStart`.
- **Formulas** compile through the calc compiler (`src/calc/sql`, with the same `calcScope()` as calculated fields). A row-level formula runs in WHERE, an aggregate one as a member filter or in HAVING.
- **Table calc filters** on a plain field or aggregate work now. On a quick table calc they report "needs table calcs (#23)".
- **Sorting.** Alphabetic and data source order sort by value; manual puts the listed members first. A field sort is a `sort_<i>` CTE over `dimf` (it sees context and dimension filters, not measure filters), looked up into each mark as `s<i>`; nested sorts key it on the outer headers too. `assemble()` orders headers by those values, and the SQL `ORDER BY` matches.
- **LODs and measure filters** (#24): an INCLUDE or EXCLUDE is looked up per mark by a correlated subquery in marks.`select`, not joined in through `viewLodJoins`, so `marks.having` stays where it is and measure filters work unchanged. FIXED results are `rows` columns like any row-level calc. See [src/calc/lod/README.md](../calc/lod/README.md).

## Choices worth knowing

- **Calculated fields** compile through `src/calc/sql`. A row-level calc is a column of the `rows` stage named by its field id, so pills, bins and (with #21) filters read it like any column. An aggregate calc is an `AGG` pill compiled inline in `marks`. Pass the workbook's parameters in `CompileOptions.parameters`; calcs read their current values as constants.
- **Bins, groups and sets** compile in `fieldSql()` with the builders in `src/calc/params` (#25). A bin is `FLOOR(x / size) * size`, its size a number or a parameter. A group is a `CASE` that maps members to labels. A set is a boolean: a fixed set is `x IN (...)`, a condition or Top N set is `EXISTS` on its `"$set_<id>"` CTE over `ctx`. `addSetCtes` runs after every other stage, scans their SQL for those CTE names and adds them first in `fixed`, in dependency order, so sets work in columns, calcs, filters, sorts and other sets. A set pill shows as In / Out. A set can't be read by a data source or context filter, which run before step 4.
- **Columns by field id.** The SQL reads `dsv_<data source id>`, which `src/data` builds with every column field under its id (cast to its type). `CompileOptions.source` picks another relation.
- **Integer sums** are cast to `BIGINT`. DuckDB sums integers into a 128-bit `HUGEINT`, which Arrow hands over as a decimal.
- **Show Empty** pads with the values present in the result. It doesn't run a separate domain query yet.
- **Axis ranges** are shared by every pane and every page, so the axis doesn't jump while paging. Measure axes include zero; stacked marks use the stack totals.
- **Marks cards that split marks differently** (Color only on the second card of a dual axis) need one query per level of detail and are reported for now.
- **The Automatic mark rule** lives in Show Me (`autoMarkType`, #17). `compile()` calls it, so a suggestion and the compiled view never disagree.
