# src/data: files, DuckDB and field inference

Loads CSV, Parquet and JSON files into DuckDB-WASM and turns their columns into spec fields ([#12](https://github.com/WesleyVeeningen/Diagram-Maker/issues/12)). Everything is exported from `index.ts`, except the Node engine.

| File               | What it holds                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `engine.ts`        | `QueryEngine` / `QueryResult` and `makeEngine()`, shared by both DuckDB builds                 |
| `extensions.ts`    | The DuckDB version, and the Parquet and JSON extension files we serve, with their hashes       |
| `browserEngine.ts` | `createEngine()`: the async build in a Web Worker, with query cancellation                     |
| `nodeEngine.ts`    | `createNodeEngine()`: the blocking build for tests. Import it directly, never from the browser |
| `load.ts`          | `loadDataSource()`, `refreshView()`, `buildViewSql()`, `exportParquet()`                       |
| `infer.ts`         | `inferFields()`: DuckDB types plus a sample to the four field properties                       |
| `fields.ts`        | Data pane edits on a `DataSource`: rename, hide, change type, change role                      |
| `files.ts`         | File picker and drag and drop helpers                                                          |
| `sql.ts`           | Quoting and the `ds_<id>` / `dsv_<id>` names                                                   |
| `serverClient.ts`  | HTTP client for the database server in `server/` (#32): connect, browse, extract, live query   |
| `serverSource.ts`  | `loadServerTable()` (a database table as a data source) and `withServerSources()` (live mode)  |

## How it fits together

```ts
const engine = await createEngine();
const file = await pickDataFile(); // or dataFilesFromDrop(event)[0]
let orders = await loadDataSource(engine, file!); // table ds_orders, view dsv_orders
orders = setFieldDataType(orders, 'quantity', 'string');
await refreshView(engine, orders); // the view now casts quantity
const result = await engine.run('SELECT "region", SUM("sales") FROM "dsv_orders" GROUP BY ALL');
```

- **Table `ds_<id>`** holds the file as loaded (an extract, in Tableau terms). The file itself is dropped after loading.
- **View `dsv_<id>`** exposes every column field **by field id**, with `TRY_CAST` where the user changed the type. Values that don't convert become null. Queries should read the view, never the table. Renames and hiding are spec-only and never reach SQL.
- **Reloading** a file with `existing` keeps the user's edits on columns that are still there, drops columns that are gone and adds new ones.
- **Security** (risk R7): the engine only reads and writes its own `files/` folder. `SET enable_external_access = false` runs when the engine starts, so SQL can't fetch URLs. The Parquet and JSON readers are loaded just before that.
- **Extensions** ([#51](https://github.com/WesleyVeeningen/Diagram-Maker/issues/51)): DuckDB's Parquet and JSON readers are separate `.wasm` files. We serve them ourselves, so the app works offline and never fetches code from extensions.duckdb.org. `pnpm install` runs `scripts/fetch-duckdb-extensions.mjs`, which downloads them once into `public/duckdb-extensions/` (git-ignored) and checks each against the SHA-256 in `extensions.ts`. Vite copies them into the build, and the engine points `custom_extension_repository` at them. The Node engine reads the same files from `public/`. An extension only loads in the DuckDB it was built for: after bumping `@duckdb/duckdb-wasm`, update `extensions.ts` (`extensions.test.ts` fails until the version and hashes match) and run `pnpm extensions`.
- **Cancellation** (Q6): `run(sql, { signal })` in the browser stops the query in DuckDB between execution steps (checked: a big join aborted after 200 ms rejects within ~10 ms and the engine keeps working). The Node build is blocking, so there the signal is only checked before and after.
- `run()` without a signal shares one promise for the same SQL in flight (architecture §8).

## Database tables (#32)

`server/README.md` has the server, its security rules and the live subset. On this side:

- **Extract**: the server streams the table as Arrow IPC, `engine.insertArrow()` turns it into table `ds_<id>`, and `dataSourceFromTable()` infers the fields and builds the view, the same path a loaded file takes.
- **Live**: `loadServerTable()` reads 100 rows to learn the columns (types come from the database, text is not re-guessed), then drops them again. `withServerSources(engine)` wraps the DuckDB engine: a query that reads a bound live source's `"dsv_<id>"` goes to the server and comes back as a `QueryResult` with an Arrow table, so the canvas pipeline doesn't change. When the server answers `unsupported`, the wrapper loads a full extract once, runs the query in DuckDB and reports why through its notice callback. `refused` and other errors are errors.
- The workbook keeps only `{ kind: 'server', server: 'host:port', database, table: 'schema.table', mode }`. The server address, its token and the password are never in the spec.

## Inference rules

From [data-and-fields.md](../../docs/recon/data-and-fields.md) §4 and §6:

- Numbers are continuous **SUM** measures. Text, dates and booleans are discrete dimensions (COUNTD for text, MAX for dates). ID-like numbers stay measures until the user changes them.
- A text column takes another type when its values are all of that type, or at least 90% (`MIXED_TYPE_SHARE`). The rest become null. Only `yyyy-mm-dd` and `yyyy-mm-dd hh:mm[:ss]` count as dates, and they must exist (2024-02-29 does, 2023-02-29 doesn't). Codes with leading zeros and digit strings longer than BIGINT stay text.
- Column names that look geographic get a geographic role. Latitude and longitude average; a numeric postcode is a dimension.
- Field ids are the column names (`$` at the start becomes `_$`). Field names are cleaned up: `order_date` becomes `Order Date`, `customer_id` becomes `Customer ID`.

## Tests

`pnpm test` covers inference edge cases (nulls, mixed types, dates, leap days, unicode) and loads `fixtures/orders.csv` through the Node engine. Generate the 1M-row file with `node fixtures/scripts/generate-orders.js` and the same suite also loads it and times a `GROUP BY`.
