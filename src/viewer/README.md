# viewer (#30)

The read-only viewer page and Share. Architecture: `docs/architecture.md` §12 Q3.

| File                          | What it does                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `link.ts`                     | Viewer links: `?wb=<url>` for a hosted `.dmwx`, `#spec=` for sample workbooks |
| `load.ts`                     | Fetches (capped), unpacks, validates and loads a shared workbook into DuckDB  |
| `sample.ts`                   | The built-in sample data (`sample/orders.csv`) and the check for it           |
| `session.ts`                  | The viewer's DuckDB engine and data session, and Share's Parquet export       |
| `actions.ts`                  | The action hook: dashboard actions (#28) plug a runner in here                |
| `ViewerApp.tsx`               | The page: loading, errors, then the viewer                                    |
| `Viewer.tsx`                  | Top bar, tabs, and the sheet, dashboard or story (src/stories) on screen      |
| `SheetPage.tsx`               | A sheet with its filters and parameters; story points use it too              |
| `ViewerDashboard.tsx`         | A dashboard, read-only: tiles from `src/dashboard`'s layout engine            |
| `ViewerChart.tsx`             | One chart: the editor's pipeline and renderer, plus mark events               |
| `controls.tsx`                | Filter cards and parameter controls, reusing the editor's                     |
| `ShareButton.tsx`             | Share in the editor's top bar: export the `.dmwx`, build the link             |
| `model.ts`, `shareContext.ts` | Plain helpers and the context App uses to hand Share the engine               |

## Links

- `?wb=<url>` opens a `.dmwx` from any static host. The host must be this app's own origin,
  or send `Access-Control-Allow-Origin`. The file is fetched without cookies.
- `#spec=<text>` carries the workbook spec itself (deflated, base64url). It only works for
  workbooks whose every data source is the built-in sample (`orders.csv`, with the same
  rows); the viewer brings that data itself. The hash never reaches a server.

## Safety

A link can point anywhere, so nothing from it is trusted:

- The download stops at 512 MB (`readCapped`); `unpackWorkbook` caps the entry count and the
  total unpacked size before inflating anything (`UNPACK_LIMITS` in `src/workbook`).
- A `#spec=` inflates into a fixed 4 MB buffer, and its text is at most 256 KB.
- Every workbook goes through `migrate` (the schema) and `validate()`. Problems show in the
  top bar; a sheet that can't be drawn says so in its own tile.
- Text tiles are text nodes, never HTML. Images and links take only `http(s)` (and inline
  PNG/JPEG/GIF/WebP images); web page tiles show a link instead of an embedded page.
- DuckDB has external access off (`src/data`), so a workbook can't make it fetch URLs.

## Actions

Each dashboard on screen makes a runner with `createViewerActions(context)`. The context is
`{ dashboard, getWorkbook, apply, highlight, navigate }`; `run(event)` gets every select and
hover in that dashboard's zones. Dashboard actions plug in with
`setViewerActions((context) => createActionRunner(context))`. Until then nothing happens.
