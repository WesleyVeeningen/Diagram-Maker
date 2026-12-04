# src/calc: the calculation language

Lexer, parser, type and level checker, and function catalog for calculated fields (#14).
`sql/` turns a checked formula into one DuckDB SQL expression (#22).

```ts
import { checkFormula, functionCatalog, completeFunction } from './calc';

const result = checkFormula('SUM([Profit]) / SUM([Sales])', { fields, parameters });
// result.dataType 'float', result.level 'aggregate', result.diagnostics []
```

| File           | What it does                                                                    |
| -------------- | ------------------------------------------------------------------------------- |
| `lexer.ts`     | Tokens with spans. Comments, `[field]` with `]]` escapes, `'it''s'`, `#dates#`. |
| `parser.ts`    | Pratt parser to the AST in `ast.ts`. Stops at the first syntax error.           |
| `checker.ts`   | Data type and aggregation level for every node, with mixing errors.             |
| `functions.ts` | Function catalog: signatures, level, return type rule, docs and an example.     |
| `sexpr.ts`     | Prints an AST as `(+ 1 (* 2 3))`, for tests and debugging.                      |

## Choices the recon left open

Grammar and semantics come from `docs/recon/calculations.md` §1, §2 and §4. Where it says
**[unverified]**, this is what we picked:

- Unary minus binds tighter than `^`, so `-2^2` is `4`. `^` is left-associative.
- Comparisons don't chain: `a < b < c` is a syntax error.
- `ELSE IF` opens a nested `IF` that needs its own `END`; `ELSEIF` doesn't.
- Bare names (`Sales` without brackets) are field references. A name followed by `(` is a call.
- Dates must be ISO: `#2024-01-31#` or `#2024-01-31 13:45:00#`.
- LOD dimensions can be any row-level expression, like `{FIXED YEAR([Order Date]) : …}`.
- The body of an LOD must be an aggregate, even a constant one (`{FIXED : 1}` is an error).
- Field names match exactly first, then case-insensitively.

## Levels

`constant` < `row` < `viewLod` and `constant` < `aggregate` < `tableCalc`. Constants mix with
anything. A row-like level (`row`, `viewLod`) next to an aggregate-like one (`aggregate`,
`tableCalc`) in one operator, function, `IF` or `CASE` is an error, and the row-like part gets
the underline. FIXED results are `row`; INCLUDE and EXCLUDE results are `viewLod`. A calculated
field has the level of its own formula, checked recursively with cycle detection.

## SQL (`sql/`, #22)

```ts
import { formulaToSql } from './calc/sql';

formulaToSql('SUM([Profit]) / SUM([Sales])', { fields, parameters, weekStart: 'sunday' });
// { ok: true, sql: '(SUM("profit") / NULLIF(SUM("sales"), 0))', level: 'aggregate', ... }
```

| File           | What it does                                                                     |
| -------------- | -------------------------------------------------------------------------------- |
| `toSql.ts`     | Operators, IF/CASE, fields, parameters; inlines calcs that read other calcs      |
| `functions.ts` | SQL for every catalog function except table calcs                                |
| `dates.ts`     | Date parts, truncation, DATEADD, boundary-counting DATEDIFF, DATEPARSE formats   |
| `quote.ts`     | Identifier and literal quoting. Nothing the user typed is pasted into SQL as is. |

The compiler reads calc pills through it (`compileCalc` in `src/compiler/columns.ts`): row-level
calcs become columns of the `rows` stage named by field id (`addRowCalcs`), aggregate calcs are
`AGG` measures compiled inline in `marks`. An LOD expression compiles to the column
`src/calc/lod` (#24) computes in its step and joins in. Table calc functions run on the marks
(`src/calc/table-calcs`, #23).

Semantics we spell out instead of trusting DuckDB (calculations.md §1.3, architecture.md §7.2):

- `x / 0` and `x % 0` are NULL (`NULLIF`). `integer / integer` is a float; `DIV` truncates toward zero.
- Integer `+ - *` widen to `BIGINT`, so two `INTEGER` columns can't overflow.
- Functions that would fail on one bad value give NULL: `SQRT(-1)`, `LN(0)`, `ACOS(2)`, `CHAR` of a
  surrogate, `MAKEDATE(2024, 2, 30)`, `POWER(-8, 1/3)` (NaN). Math functions check their input;
  the rest use `try()`, which DuckDB refuses around aggregates, so aggregate-level calls go without.
- `MIN(a, b)` and `MAX(a, b)` are NULL when either side is (DuckDB's `least` skips NULLs).
- `DATEDIFF` counts boundaries. DuckDB's `date_diff('week')` doesn't, so weeks compare week starts.
  Week parts use the data source's week start unless the call passes one.
- Date parts, week starts, `DATEPARSE` formats, `PERCENTILE` and `REGEXP_EXTRACT_NTH` group
  numbers must be literals, because they change the SQL. Literal regex patterns are checked
  first (RE2 has no lookaround or backreferences).
- `NOW()` and `TODAY()` are UTC and evaluated by DuckDB, so `compile()` stays pure.
