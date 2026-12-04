# src/ui/canvas: from a sheet to pixels

Wires data, compiler and renderer together for the sheet on screen ([#19](https://github.com/WesleyVeeningen/Diagram-Maker/issues/19), architecture.md §5).

```
file ─► DataSession.open ─► loadDataSource (DuckDB worker) ─► openDataSourceCommand ─► store
store (sheet, data source) ─► ViewPipeline.update
   compile ─► [cache hit? skip] ─► wait 30 ms ─► DataSession.query (worker, abortable)
   ─► rowsFromResult ─► assemble ─► fromPaneGrid ─► ViewState
ViewState ─► SheetView ─► createChart().render(...)        theme / resize / hover: redraw only
```

## Files

| File            | What it does                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `session.ts`    | `createDataSession(startEngine)`: the one DuckDB engine (lazy), `open(file)`, `query(sql)`      |
| `pipeline.ts`   | `createViewPipeline`: revisions, latest wins, abort, debounce, result cache. No React, no DOM   |
| `rows.ts`       | Arrow result → the plain rows `assemble()` reads (ISO dates, numbers instead of bigint/decimal) |
| `theme.ts`      | `chartTheme(mode)` from the design tokens, and watching the theme toggle                        |
| `SheetView.tsx` | The sheet: chart, loading bar, empty state, compile problems                                    |
| `Landing.tsx`   | Before any data: landing, the data pane's Connect list, the window-wide file drop overlay       |
| `files.ts`      | `useOpenFile()` and `useWindowFileDrop()`                                                       |
| `testHook.ts`   | `window.__dmView` for the e2e tests (only while `navigator.webdriver`)                          |

## Choices worth knowing

- **Latest wins.** Every spec change is a new revision. The previous query is aborted (DuckDB's `cancelSent`), and an answer that arrives anyway is dropped.
- **Debounce.** Queries start 30 ms after the last change, so holding Undo runs one query, not twenty. Compile runs right away, so errors show at once.
- **Cache.** Rows are kept per data source object and SQL (32 per source). Undo, redo and Swap (same SQL, other layout) draw without DuckDB. A reload or field change makes a new data source object, so stale rows can't show.
- **Compile errors don't blank the view.** The last good view stays, dimmed, under a callout with the diagnostics. Without one, the problem takes the sheet.
- **Loading never flashes.** The progress bar and dimming fade in only after a query has run for 300 ms.
- **Opening a file is an undo step** that starts a new workbook, so a stray drop never loses work.
- **Selection** lives in the chart for now (kept by mark value across requeries). Moving it into the store is for the actions work (#28).
