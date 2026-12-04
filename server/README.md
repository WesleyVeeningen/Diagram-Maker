# server: database connections, Postgres first (#32)

A small Node server that lets the app read a Postgres table. The app never talks to the database itself: it talks to this server over HTTP on your own machine.

- **Extract**: the server streams the table (or its first rows) to the app as Arrow. It loads into DuckDB-WASM like a file, so every feature works, offline too. **Refresh extract** in the data pane reads it again.
- **Live**: the table stays in Postgres. The app sends each view's compiled query, and the server runs it read-only and sends the result back as Arrow, in the same shape DuckDB gives.

Node 24 or newer runs the TypeScript directly (type stripping, no build step). The only dependencies are `pg` and `apache-arrow`, which the app already uses.

## Start it

```sh
pnpm server
# Diagram Maker server on http://127.0.0.1:8787
# Allowed origins: http://localhost:5173, http://127.0.0.1:5173, http://localhost:4173, http://127.0.0.1:4173
# Token for the Connect to Postgres dialog: 3q2-...
```

Then, in the app's data pane, pick **Connect › PostgreSQL**. Enter the server address and the token it printed, then the database login, then pick a schema, a table and the mode.

The token works like a local notebook server's: a new random one on every start, shown once on the terminal that started the server. Every request needs it (`Authorization: Bearer <token>`). It is never saved in a workbook, a file or a viewer link. The app keeps it in memory for the tab, so a reload asks for it again.

## Settings

All optional, from the environment:

| Variable                                                                     | Default                                      | What it does                                                                                                                                     |
| ---------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DM_SERVER_HOST`                                                             | `127.0.0.1`                                  | Address to bind. Keep it local unless you know why not.                                                                                          |
| `DM_SERVER_PORT`                                                             | `8787`                                       | Port                                                                                                                                             |
| `DM_SERVER_TOKEN`                                                            | random on every start                        | A fixed token (at least 16 characters), for scripts and tests                                                                                    |
| `DM_ALLOWED_ORIGINS`                                                         | the Vite dev and preview origins             | Comma-separated origins the app may call from. Anything else gets a 403.                                                                         |
| `DM_ALLOWED_HOSTS`                                                           | `127.0.0.1`, `localhost`, `[::1]` + port     | `Host` headers the server answers (against DNS rebinding)                                                                                        |
| `DM_STATEMENT_TIMEOUT_MS`                                                    | `15000`                                      | `statement_timeout` for live queries                                                                                                             |
| `DM_EXTRACT_TIMEOUT_MS`                                                      | `120000`                                     | `statement_timeout` for each extract chunk                                                                                                       |
| `DM_LIVE_MAX_ROWS`                                                           | `100000`                                     | A live result with more rows is refused (never cut short: a cut result would draw a wrong chart)                                                 |
| `DM_LIVE_MAX_BYTES`                                                          | 64 MB                                        | The same for the Arrow size                                                                                                                      |
| `DM_EXTRACT_MAX_ROWS`                                                        | `5000000`                                    | An extract stops here                                                                                                                            |
| `DM_MAX_CONNECTIONS`                                                         | `8`                                          | Open connections at once                                                                                                                         |
| `DM_CONNECTION_IDLE_MS`                                                      | 30 minutes                                   | A connection the app hasn't used for this long is closed (a closed tab never says goodbye)                                                       |
| `DM_PG_HOST`, `DM_PG_PORT`, `DM_PG_DATABASE`, `DM_PG_USER`, `DM_PG_PASSWORD` |                                              | Pins one login, so its password never goes through the browser: leave the dialog's password empty for exactly this host, port, database and user |
| `DM_PG_SSLMODE`                                                              | `prefer` on this machine, else `verify-full` | The SSL mode for the pinned login. The dialog's choice never applies to it, so its password can't be sent unencrypted by asking for `disable`    |
| `DM_PG_SSL_ROOT_CERT`                                                        |                                              | A CA file for SSL mode `verify-full` with a private CA                                                                                           |

The server never reads `PGPASSWORD` or `~/.pgpass`: a password the server holds would otherwise go to whatever host the app names. A pinned password is sent to its own login only; any other login with an empty password connects without one.

SSL modes mean what they mean in libpq: `verify-full` checks the certificate and host name, `require` and `prefer` encrypt without checking, `disable` doesn't encrypt. The dialog picks `verify-full` for any host but this machine.

## Use a read-only role

The server already reads only (see below), but give it a role that can't do anything else either:

```sql
CREATE ROLE dm_reader LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE mydb TO dm_reader;
GRANT USAGE ON SCHEMA public TO dm_reader;
GRANT SELECT ON public.orders TO dm_reader; -- only the tables people may chart
```

The dialog only lists tables the role may `SELECT` from. The tests connect as exactly this role.

## Security

- **Credentials stay on the server.** The password is sent once, when connecting, and lives in the connection pool's memory until the server stops. Responses carry `host:port`, database and user, never the password. The workbook stores only `{ kind: 'server', server: 'host:port', database, table: 'schema.table', mode }`, so a `.dmw`, a `.dmwx` or a viewer link never holds a credential. Server extracts are not packed into a `.dmwx`.
- **Local and allow-listed.** Binds `127.0.0.1`. Checks the `Host` header, then the `Origin` against `DM_ALLOWED_ORIGINS` (strict CORS: the one origin, no credentials, `Authorization` and `Content-Type` headers only), then the token, compared in constant time, then that the request target is a plain `/path`. JSON bodies only, at most 1 MB. A request can't throw past the handler, and a database that hangs up or stops answering is an error, not a crash. The app only talks to a server over `http://` on this machine; anywhere else needs `https://`.
- **Limits hold while data moves.** Postgres sends a whole FETCH at once, so the first one asks for a single row and the next ones for about 4 MB by the widest row so far. A live result is counted as it arrives and refused past `DM_LIVE_MAX_ROWS` or `DM_LIVE_MAX_BYTES`. An extract sends each batch and waits for the app to take it before reading the next; when the app hangs up, or stops reading for 30 seconds, the extract stops and its connection goes back to the pool. One limit is left: a single value over about 512 MB (Node's longest string) can't be read, and ends the server. Live SQL can't build one (no `||`), so only a table that holds one can.
- **Read-only, one statement, with a timeout.** Every query runs inside `BEGIN READ ONLY`, with `SET LOCAL statement_timeout`, as `DECLARE ... CURSOR FOR <query>` sent with the extended protocol. Postgres only accepts a single SELECT there, and the read-only transaction stops a write hidden in a function. The transaction is always rolled back.
- **Names are checked, then quoted.** A schema, table or column from the app is looked up in `pg_catalog` (with bound parameters) and only then used, always quoted. Postgres' own schemas (`pg_catalog`, `information_schema`, `pg_toast`, temp schemas) are never listed or read.
- **Live SQL is checked before it runs** (`src/dialect.ts`): no `;`, no comments, no `$` quoting, no other table than the data source (FROM and JOIN may only read the query's own CTEs or a subquery), only allow-listed functions, no typed literals but `DATE` and `TIMESTAMP`, and no Postgres keyword (`CURRENT_USER`, `ROW`, `TABLE`, ...) used as a name. A qualified name is always `relation.column`, with a CTE or FROM alias of the query in front; because Postgres reads `t.f` as the function call `f(t)` when `t` has no column `f`, the server also checks that none of those column names is a function. The checks run again on the SQL after the rewrites, and `GROUP BY ALL` must end its clause. The query's CTEs run `MATERIALIZED` and FROM subqueries get `OFFSET 0`, so Postgres plans each level on its own: folded together, a short query could take gigabytes to plan, past any `statement_timeout`. A write is **refused**, never sent.
- **Errors don't leak.** Connection errors say what failed (wrong password, unreachable `host:port`, bad SSL) without echoing anything typed. Every message goes through `redact()`. The log has one line per request: method, path, status, time. Connection ids show as `:id`.

## Live mode: a documented subset

The compiler writes DuckDB SQL. Live mode translates a **subset** of it to Postgres, and runs anything else on an extract instead, with a message in the data pane saying why. That is the smaller, safer option than a full dialect pass: the translator is an allow-list, so a construct it doesn't know can never reach Postgres in a form we haven't tested.

Supported, and tested against `fixtures/expected`:

- `SELECT`, `WITH` (top level), `FROM`/`JOIN` on the query's own CTEs, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY ... NULLS FIRST/LAST`, `LIMIT`, `IN (...)`, `IN (SELECT ...)`, `CASE`, `BETWEEN`, `IS [NOT] NULL`, `IS [NOT] DISTINCT FROM`
- `GROUP BY ALL` → the positions of the select items without an aggregate
- `SUM`, `AVG`, `MIN`, `MAX`, `COUNT`, `COUNT(DISTINCT)`, `STDDEV_*`, `VAR_*`, `COALESCE`, `NULLIF`, `ABS`, `FLOOR`, `CEIL`, `ROUND`, `SQRT`, `POWER`, `LN`, `EXP`, `UPPER`, `LOWER`, `LENGTH`, `GREATEST`, `LEAST`
- `year()`, `quarter()`, `month()`, `day()`, `hour()`, `minute()`, `dayofweek()`, `isodow()`, `dayofyear()` → `CAST(EXTRACT(...) AS BIGINT)`
- `date_trunc('year' | 'quarter' | 'month' | 'week' | 'day' | 'hour' | 'minute', x)`
- `CAST(x AS DATE | BIGINT | INTEGER | DOUBLE | VARCHAR | BOOLEAN | TIMESTAMP)`, and `DATE '...'` and `TIMESTAMP '...'` values
- `/` divides as floating point, like DuckDB (`a * CAST(1 AS DOUBLE PRECISION) / b`)
- Text compares and sorts by code point (`COLLATE "C"` on text columns), like DuckDB

That covers bars, text tables, nesting, crosses, dates by part and by month, scatter plots, small multiples, stacks, filters with `IN` and `HAVING`, heat maps, dual axes, histograms, measure values, aggregate calcs like `SUM([Profit]) / SUM([Sales])`, and table calcs (they run after the query, in the app).

Runs on an extract instead: other DuckDB functions (`date_diff`, `median`, string functions, `||`, `//`, `INTERVAL`, `QUALIFY`, window functions) and Sunday-start weeks. A bare division by zero is an error in Postgres where DuckDB gives Infinity.

## Tests

```sh
pnpm test:server   # translator and HTTP gate always; Postgres tests when DM_TEST_PG_HOST is set
pnpm e2e:postgres  # the app, the server and Postgres, headless
```

The Postgres tests need a real Postgres and an admin login in `DM_TEST_PG_HOST`, `DM_TEST_PG_PORT`, `DM_TEST_PG_USER`, `DM_TEST_PG_PASSWORD` and `DM_TEST_PG_DATABASE`. Locally, for example:

```sh
docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=local-only postgres:17
DM_TEST_PG_HOST=127.0.0.1 DM_TEST_PG_PASSWORD=local-only pnpm test:server
```

`test/pg.ts` loads `fixtures/orders.csv` into `public.orders` and makes the `dm_reader` role, with a fresh random password each run. CI runs both commands against a `postgres` service container (the `server` job).

| File                 | What it holds                                                              |
| -------------------- | -------------------------------------------------------------------------- |
| `src/main.ts`        | Starts the server and prints the address and token                         |
| `src/config.ts`      | Settings from the environment                                              |
| `src/app.ts`         | The HTTP API: Host, Origin, CORS and token checks, routes                  |
| `src/connections.ts` | Open connections (pg pools) in memory, SSL modes                           |
| `src/catalog.ts`     | Schemas, tables and columns from `pg_catalog`                              |
| `src/run.ts`         | Read-only transaction, timeout, cursor; live results and streamed extracts |
| `src/dialect.ts`     | The live subset: DuckDB SQL → Postgres, or why not                         |
| `src/arrow.ts`       | Postgres text values → Arrow columns                                       |
| `src/errors.ts`      | Error codes, safe messages, `redact()`                                     |

### API

| Method and path                     | Body or query                                                     | Answer                           |
| ----------------------------------- | ----------------------------------------------------------------- | -------------------------------- |
| `GET /api/health`                   |                                                                   | `{ ok: true }`                   |
| `POST /api/connections`             | `host, port, database, user, password?, sslMode`                  | `{ id, server, database, user }` |
| `DELETE /api/connections/:id`       |                                                                   | 204                              |
| `GET /api/connections/:id/schemas`  |                                                                   | `{ schemas }`                    |
| `GET /api/connections/:id/tables`   | `?schema=`                                                        | `{ tables: [{ name, kind }] }`   |
| `POST /api/connections/:id/extract` | `schema, table, limit?`                                           | Arrow IPC stream                 |
| `POST /api/connections/:id/query`   | `sql, source: { view, schema, table, columns: [{ id, column }] }` | Arrow IPC stream                 |

Errors are `{ error: { code, message } }`. `unsupported` (422) means "run it on an extract"; `refused` (403) means the query can never run.
