# Fixtures

Our own made-up test dataset. Every engine test checks its answers against these files.

This folder also holds the shared corpus and goldens the native Mac app is checked against ([docs/mac/architecture.md](../docs/mac/architecture.md) §5.3). They are generated, see [Goldens](#goldens).

## Files

| File                         | What it is                                                              |
| ---------------------------- | ----------------------------------------------------------------------- |
| `orders.csv`                 | 50 order lines (46 orders, 12 customers), small enough to check by hand |
| `expected/*.json`            | The right answers for common queries on `orders.csv`                    |
| `scripts/read-orders.js`     | Reads `orders.csv` into objects (empty field = `null`)                  |
| `scripts/expected.js`        | Reference calculation that writes or checks `expected/`                 |
| `scripts/generate-orders.js` | Generates a large CSV (1M rows by default), not committed               |

## Columns

`order_id, order_date, ship_date, customer_name, region, state, city, category, sub_category, segment, product, sales, quantity, discount, profit`

- Dates are `yyyy-mm-dd`, UTF-8 text, comma separated, fields with a comma or quote are quoted (`"Monitor 27"" 4K"`).
- `customer_name` is extra on top of the column list in the issue, so the FIXED LOD per customer query has something to fix on.
- An empty field means null.

## Edge cases in orders.csv

| Case                       | Where                                                                  |
| -------------------------- | ---------------------------------------------------------------------- |
| Leap day                   | ORD-1028 ordered 2024-02-29                                            |
| Ship date in the next year | ORD-1024 (2023-12-30 to 2024-01-03)                                    |
| Null ship_date             | ORD-1046                                                               |
| Null city                  | ORD-1043                                                               |
| Null segment               | ORD-1041                                                               |
| Null discount              | ORD-1012, ORD-1034                                                     |
| Null profit                | ORD-1021, ORD-1038                                                     |
| Profit exactly 0           | ORD-1014                                                               |
| Negative profit            | 8 lines, see `expected/negative-profit-lines.json`                     |
| Orders with several lines  | ORD-1002, ORD-1008, ORD-1019, ORD-1028                                 |
| Unicode places             | Kraków, Łódź, 東京, Zürich, São Paulo, Malmö, Reykjavík, San José, ... |
| Comma and quote in a value | `"Desk Lamp, Brass"`, `"Monitor 27"" 4K"`                              |

## Expected answers

Each file in `expected/` looks like this:

```json
{
  "name": "sales-by-region",
  "description": "SUM(sales) per region.",
  "query": { "rows": ["region"], "measures": ["SUM(sales)"], "sort": "region ascending" },
  "result": [{ "region": "East", "sum_sales": 4073 }]
}
```

`query` is a plain description for people, not the worksheet spec. Tests build the real spec themselves and compare against `result`.

Rules the answers follow (the same as Tableau):

- SUM, AVG, MIN, MAX and COUNT skip nulls. An aggregate over only nulls is null.
- A null dimension value is its own group, sorted last.
- Ratios are aggregated first, then divided: `SUM(profit) / SUM(sales)`.
- Money is rounded to 2 decimals, ratios and averages to 4. Compare money with a tolerance of 0.005.
- Text is sorted by code point, so `東京` comes after `Zürich`.
- Months and years come from `order_date`.

Check the committed answers still match the data:

```sh
node fixtures/scripts/expected.js
```

When you change `orders.csv` on purpose, check the new numbers by hand first, then run it with `--write`.

## Large dataset

```sh
node fixtures/scripts/generate-orders.js                         # 1,000,000 rows to fixtures/orders-1m.csv
node fixtures/scripts/generate-orders.js 50000 path/to/out.csv  # other size or path
```

The generator is seeded, so the same row count always gives the same file (about 136 MB for 1M rows). It uses the same columns, places and products, with about 1% nulls per nullable field, leap days in 2020 and 2024, and negative profit on heavily discounted lines.

## Goldens

`pnpm golden` writes what the web code produces for a fixed set of inputs. The Mac app's tests read the same files, so a line-by-line port is reviewed by comparing output. The web code is the oracle.

| Folder              | What is in it                                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec/valid/`       | Canonical `.dmw` files: the examples, and `everything-*` workbooks that use every property and union branch of `workbook.schema.json`. Open, save, same bytes.                                                              |
| `spec/canonical/`   | `<name>.input.dmw` is not canonical (`-0`, `1E21`, indentation, key order, a BOM...). It must open and save as `<name>.dmw`. `<name>.json` says why.                                                                        |
| `spec/invalid/`     | Files that must not open. `<name>.json` has the reason and the web app's message (the Mac app only has to reject the file).                                                                                                 |
| `spec/diagnostics/` | Files that open with problems, and the exact `validate()` output.                                                                                                                                                           |
| `spec/migrations/`  | One old file per shipped version and its result. Empty while version 1 is the only one.                                                                                                                                     |
| `spec/helpers/`     | Scripts of spec helper calls (name and JSON arguments), with the workbook after each step, or the error message when a helper throws.                                                                                       |
| `golden/calc/`      | Per formula: S-expression, data type, level, references, diagnostics with positions, SQL. Scope: `spec/valid/everything-data.dmw`.                                                                                          |
| `golden/compile/`   | A sheet, its data source and the options it ran with (`now`, parameters, week start) → SQL, pane layout, plan, diagnostics. Every example, every order-of-operations case, calcs, LODs, bins, groups, sets and table calcs. |
| `golden/assemble/`  | The compile golden's SQL run on `orders.csv` → the rows and the assembled grid.                                                                                                                                             |
| `golden/scene/`     | The grid → render input → scene, built with `approxMeasure` and the fixed test theme, so no font is involved. 640 × 400.                                                                                                    |
| `golden/format/`    | d3-format and d3-time-format specifiers × values, `formatValue`, tick formats and `approxMeasure`.                                                                                                                          |
| `golden/numeric/`   | Table calcs, regressions, forecasts, clusters, box plots, quantiles and the special functions under them.                                                                                                                   |
| `golden/model/`     | The design tokens, Show Me suggestions, dashboard layouts and edits, drop rules and story edits.                                                                                                                            |
| `compat/web/`       | A `.dmw` and a `.dmwx` saved by the web code: the workbook the definition-of-done test builds.                                                                                                                              |
| `compat/mac/`       | Written by the Mac app, by hand, not by `pnpm golden`. A web test opens every file in it.                                                                                                                                   |

```sh
pnpm golden         # rewrite everything above (except compat/mac)
pnpm golden:check   # fail when a committed file differs from what the code writes now; runs in CI
```

Rules the output follows:

- **Deterministic.** Nothing depends on the clock (every `now` is passed in), the locale (d3 formats are fixed to en-US, text sorts by code point), fonts (`approxMeasure`) or the machine. Running `pnpm golden` twice gives no diff.
- **Canonical JSON.** Keys sorted at every level, two-space indent, a trailing newline, finite numbers only. The same rule as `saveWorkbook`, so index-like keys (`"2"`, `"10"`) come first.
- **The folders are rewritten from empty**, so a golden the code no longer writes is removed, and `golden:check` reports it as a leftover.
- **Changing the web code changes a golden.** Review the diff of the golden: that is the point. If the Mac app has to follow, its tests fail until it does.

Where the inputs live: `scripts/golden/` (`workbooks.ts` for the spec corpus, `compileCases.ts` for the compile cases, one file per folder). A new key in the schema with no fixture fails the coverage test (`tests/unit/golden/coverage.test.ts`): add it to a workbook in `workbooks.ts`.
