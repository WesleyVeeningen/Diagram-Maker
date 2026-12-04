# Diagram-Maker

Build charts by dragging fields onto shelves. Runs fully in the browser, with DuckDB-WASM for queries.

## Getting started

Needs Node 24+ and pnpm 9.

```sh
pnpm install
pnpm e2e:install   # downloads headless Chromium for the e2e tests, once
pnpm dev           # dev server on http://localhost:5173
```

## Scripts

| Script           | What it does                                       |
| ---------------- | -------------------------------------------------- |
| `pnpm dev`       | Start the Vite dev server                          |
| `pnpm build`     | Typecheck and build to `dist/`                     |
| `pnpm typecheck` | Run TypeScript (strict)                            |
| `pnpm lint`      | Run ESLint                                         |
| `pnpm format`    | Format everything with Prettier                    |
| `pnpm test`      | Unit tests with Vitest                             |
| `pnpm e2e`       | End-to-end tests with Playwright (always headless) |

## Layout

| Folder          | Purpose                             |
| --------------- | ----------------------------------- |
| `src/spec`      | Worksheet spec, the shared contract |
| `src/data`      | Data loading and DuckDB             |
| `src/compiler`  | Turns a spec into queries           |
| `src/calc`      | Calculated fields                   |
| `src/render`    | Chart rendering                     |
| `src/showme`    | Chart type suggestions              |
| `src/ui`        | Shelves, panels and controls        |
| `src/dashboard` | Dashboards                          |
| `src/workbook`  | Saving and loading workbooks        |
| `src/export`    | Export to image and file            |
| `tests/unit`    | Vitest unit tests                   |
| `tests/e2e`     | Playwright e2e tests                |
