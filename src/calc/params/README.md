# Parameters, bins, groups, sets and hierarchies (#25)

The engine behind the data pane's "Create" menu. Pure functions over the spec: they build
fields and SQL fragments, and never import the compiler. `src/compiler/columns.ts` calls them
from `fieldSql()`; `src/ui/data-pane` calls them to build the fields it adds.

| File             | What it does                                                                                                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parameters.ts`  | Resolve a number or a parameter (`resolveNumber`, `resolveCount`), check and snap a new value to its list or range (`allowedValue`), pick the control (`controlFor`), reference line constants (`analyticsConstant`) |
| `bins.ts`        | `binSql(x, size)` = `FLOOR(x / size) * size`, `binSize` (number or parameter, above 0), `suggestBinSize`                                                                                                             |
| `groups.ts`      | `groupSql`: a `CASE` from members to labels, the rest keep their own value or go to "Other"                                                                                                                          |
| `sets.ts`        | `setMembershipSql` (a boolean), `setCteSql` (the members of a condition or Top N set), `combineMembers`, In / Out labels                                                                                             |
| `hierarchies.ts` | `dropOnField` (drop a field onto another to make or grow a hierarchy), `drillControl` / `drill`                                                                                                                      |
| `fields.ts`      | New bin, group and set fields from a field, with a free name                                                                                                                                                         |

## Choices worth knowing

- **Parameters are constants.** A parameter's current value is pasted into the SQL as a typed
  literal, so changing it is a spec change and a new query. Nothing is cached across values.
- **Bins start at 0.** Bucket `k` covers `[k·size, (k+1)·size)`, labelled by its lower edge, as
  in vizql.md Ex 12. A whole size on an integer field stays an integer.
- **Condition and Top N sets are CTEs over `ctx`** (step 4), named `"$set_<id>"` with one
  column `"m"`. Membership is `EXISTS (... WHERE "m" IS NOT DISTINCT FROM x)`, so null can be a
  member. Top N ties go to the member that sorts first, like Top N filters (#21).
- **Combined sets** (`OR`, `AND`, `AND NOT`) combine the two members' tests and need both sets
  on the same field.
- **Drill** uses `drillDown` / `drillUp` from `src/spec/helpers/shelves.ts`. A pill shows "−"
  when drilling up changes the sheet, else "+" when drilling down does.

Tests: `params.test.ts` (unit) and `duckdb.test.ts` (end to end on `fixtures/orders.csv`).
