# src/calc/lod: level of detail expressions (#24)

`{FIXED …}`, `{INCLUDE …}` and `{EXCLUDE …}` as CTEs, each in its step of the order of operations ([architecture.md §6, §7.3](../../../docs/architecture.md), [calculations.md §4](../../../docs/recon/calculations.md)).

| File        | What it does                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `token.ts`  | An LOD compiles to a column named after what it computes: `"$lod_<hash>"` (FIXED) or `"$vlod_<hash>"`        |
| `plan.ts`   | `LodPlanner`: those columns as CTEs and joins                                                                |
| `stages.ts` | The two compiler hooks (`addFixedLods`, `addViewLods`), and the filters that can't read an LOD at their step |
| `*.test.ts` | `recon.test.ts` and `orders.test.ts` run every example in DuckDB, `plan.test.ts` checks the SQL and errors   |

## How it plugs in

The calc compiler (`src/calc/sql`) knows nothing about stages. For an LOD node it writes the column name from `token.ts`, so the same LOD gets the same column wherever it is written. `SqlScope.translate` lets the planner take over any node while it compiles an LOD's body.

`src/compiler/extensions.ts` calls two hooks:

1. **`addFixedLods`**, at the end of `addRowCalcs`. Every `"$lod_…"` the query reads becomes a CTE grouped by its dims over `ctx` (step 4), `LEFT JOIN`ed into the `rows` stage with `IS NOT DISTINCT FROM` (a null is its own group). Table-scoped `{ SUM([Sales]) }` is a one-row CTE, `CROSS JOIN`ed. After that it's an ordinary row column, so it can be a dimension, binned, filtered at step 5 and aggregated.
2. **`addViewLods`**, in `addViewLod`. Every measure that reads an INCLUDE or EXCLUDE is computed in its own CTE over `dimf` (step 6), grouped by the view's dimensions, and looked up per mark with a correlated subquery. The lookup is its own `SELECT` item, like the field sorts, because DuckDB refuses a correlated subquery inside an aggregate. The `marks` query keeps its `HAVING`, so measure filters work unchanged.

## Choices worth knowing

- **How an aggregate reads INCLUDE and EXCLUDE.** When the argument reads only LODs (and constants), the aggregate runs over the LOD's own rows, one per combination of its dims: `AVG({INCLUDE [Category] : SUM([Sales])})` is the average of the category totals, however many rows each has, and `SUM({EXCLUDE [Year] : …})` is the one value the mark gets. When it also reads fields or FIXED results, like `SUM([Sales] / {EXCLUDE …})`, the LOD is joined to every row and the aggregate runs over the rows. FIXED results are always row-level, so `AVG({FIXED [Customer] : SUM([Sales])})` weighs customers by their rows (calculations.md §4.2).
- **Nesting.** INCLUDE and EXCLUDE are relative to the LOD around them, or to the view at the top. Everything inside a FIXED runs over `ctx`, like the FIXED. A FIXED can be the dim of another FIXED.
- **Matching dims.** Dims are matched by field and date level, since a YEAR pill and `YEAR([Order Date])` compile to different SQL. `EXCLUDE [Order Date]` drops the date at any level, `EXCLUDE YEAR([Order Date])` (or `DATEPART('year', …)`) only the year, and `DATETRUNC('month', …)` the month truncation. INCLUDE of a dim the view already has adds nothing. Any other expression is matched by its SQL.
- **The view's level of detail** is every dimension in the query: headers, pages, Color, Detail and the other Marks card fields. Dimensions on Tooltip are `ATTR` and don't count.
- **Sets and Top N.** #25's set CTEs and the FIXED CTEs share step 4 and both read `ctx`; the sets come first, so a FIXED can be grouped by a set. A set filter is a dimension filter (step 5), so it hides members without changing a FIXED.
- **Filters and sorts on a row-level calc** (FIXED results included) put the calc in the `rows` stage even when it isn't on a shelf, so step 5 can read it.

## What isn't supported yet

Each is an error on the pill or filter, never a wrong number:

- A context or data source filter that reads an LOD: they run before FIXED.
- Top N and condition filters (step 4 CTEs over `ctx`, #21) that read an LOD.
- Dimension, measure and table calc filters, and sorts, on INCLUDE or EXCLUDE results.
- INCLUDE or EXCLUDE as a dimension, or with measures disaggregated.
