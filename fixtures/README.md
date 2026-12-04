# Fixtures

Our own made-up test dataset. Every engine test checks its answers against these files.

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
