# src/calc: the calculation language

Lexer, parser, type and level checker, and function catalog for calculated fields (#14).
No SQL is generated here; that is #22.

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
