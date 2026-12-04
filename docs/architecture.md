# Architecture: modules, data flow and risks

Phase 2 plan for [#10](https://github.com/WesleyVeeningen/Diagram-Maker/issues/10) (tracking: #1). It turns the five recon docs into module boundaries, typed interfaces, a pipeline and a build order. Wave 3 starts once this is signed off.

Inputs:

| Recon doc                                                    | Used for                                                                |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [`recon/vizql.md`](recon/vizql.md)                           | Table algebra, pane grid, Automatic mark, Show Me                       |
| [`recon/data-and-fields.md`](recon/data-and-fields.md)       | Field model (four properties), data sources, joins and relationships    |
| [`recon/calculations.md`](recon/calculations.md)             | Calc language, levels, table calcs, LOD, parameters, sets, groups, bins |
| [`recon/filters-analytics.md`](recon/filters-analytics.md)   | The 10-step order of operations, analytics pane                         |
| [`recon/dashboards-sharing.md`](recon/dashboards-sharing.md) | Dashboards, actions, undo, sharing, file formats                        |

We copy how Tableau **works**, never how it looks. No Tableau names, icons or screenshots in the product. The visual language is in `docs/design.md` (#9).

**How to read the interfaces.** The TypeScript in this doc is the shape each module must export. Names and fields can move during implementation, but the boundaries, the purity rules and the direction of the data flow are what this doc fixes. The spec types are a sketch for #11, which owns the real ones.

---

## 1. Stack

| Layer                 | Choice                                                                                                                                                                                        | Why                                                                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language              | TypeScript, `strict`                                                                                                                                                                          | Already in the scaffold (#7). The compiler and calc checker are type-heavy code, so the compiler should catch mistakes.                                                                                                                                                                             |
| App framework         | React 19 + Vite 8, client only                                                                                                                                                                | Already in the scaffold. Everything runs in the browser, so Next.js's server rendering and routing give us nothing until the stretch server (#32). The build is a static site.                                                                                                                      |
| Package manager       | pnpm                                                                                                                                                                                          | Already in the scaffold.                                                                                                                                                                                                                                                                            |
| Query engine          | **DuckDB-WASM** (`AsyncDuckDB`, which runs in its own Web Worker)                                                                                                                             | Columnar, vectorised SQL with `GROUP BY`, `GROUPING SETS`, window functions, `UNPIVOT`, `QUALIFY` and `IS NOT DISTINCT FROM`. That covers everything in the order of operations. It reads CSV, Parquet and JSON natively. The same SQL can later run on Postgres through #32 with a dialect switch. |
| Results               | Apache Arrow tables (they come with DuckDB-WASM)                                                                                                                                              | Columnar results cross the worker boundary without a row-by-row copy.                                                                                                                                                                                                                               |
| State                 | Zustand                                                                                                                                                                                       | Small, framework-light, works well with immutable updates. The store holds the workbook spec and nothing derived.                                                                                                                                                                                   |
| Spec types and schema | zod 4 in `src/spec`                                                                                                                                                                           | One definition gives the TS types, runtime validation when a file is opened, and `z.toJSONSchema()` for the JSON Schema #11 must publish. Hand-writing both would drift. (Final call is #11's.)                                                                                                     |
| Calc parser           | Hand-written lexer + Pratt parser                                                                                                                                                             | Precise positions and our own error messages ("Cannot mix aggregate and non-aggregate…") matter more than grammar brevity. No generator dependency.                                                                                                                                                 |
| Rendering             | **Our own scene graph + Canvas 2D**, with an SVG serializer for export. D3 helper modules only: `d3-scale`, `d3-shape`, `d3-array`, `d3-format`, `d3-time`, `d3-quadtree`. **Not Vega-Lite.** | See §1.1.                                                                                                                                                                                                                                                                                           |
| Drag and drop         | `@dnd-kit/core` (#16 makes the final call)                                                                                                                                                    | Pointer and keyboard dragging both work, which the recon lists as an accessibility need. The drop-target rules stay in a pure `canDrop()` function, so the library is replaceable.                                                                                                                  |
| Zip (`.dmwx`)         | `fflate`                                                                                                                                                                                      | Small, fast, works in a worker.                                                                                                                                                                                                                                                                     |
| PDF export            | `jspdf` + `svg2pdf.js`                                                                                                                                                                        | Vector PDF straight from our SVG output. (#26 can swap it.)                                                                                                                                                                                                                                         |
| Tests                 | Vitest (unit and DuckDB integration in Node), Playwright headless (e2e, screenshots)                                                                                                          | Already in the scaffold. The scaffold's `tests/unit/duckdb.test.ts` shows how to run the blocking DuckDB build in Node, which is what the compiler integration tests use.                                                                                                                           |

### 1.1 Renderer decision: own scene graph on Canvas, not Vega-Lite

The epic left this open between Vega-Lite and D3. We pick D3's math modules plus our own renderer, because of how the pane grid works.

1. **The pane grid is our compiler's output, not the renderer's.** Table algebra (`/`, `×`, `+`, layers) gives us nested row and column headers, a pane per tuple, and axes that are shared per row or column of panes (vizql.md §4). Vega-Lite has its own layout algebra (`facet`, `concat`, `layer`, `resolve`). A facet takes one row field and one column field, so nested headers like `Segment / Category` need a concatenated key and lose their nested header look. Expressions like `Region × Sales + Profit` need `hconcat` of facets with independent scales. We would be translating one layout algebra into a weaker one and debugging both. With our own renderer, the `PaneLayout` from the compiler _is_ the layout.
2. **The data is already aggregated.** DuckDB returns one row per mark. Vega's dataflow would re-run its own transforms and scale inference on every spec change, and rebuilding a Vega view for a 9 × 4 small-multiples grid costs tens of milliseconds before anything changes on screen.
3. **Interaction is ours, not a chart library's.** Selection is kept by tuple value across sheets, highlight dims non-matching marks on other sheets, headers are drop targets and selection targets, and table-calc filters and Hide mask marks after layout. All of these need direct access to the marks and their hit areas.
4. **Performance target.** #15 asks for 60 fps at 10k marks. Canvas 2D with a quadtree for hit testing does that easily. SVG with 10k nodes does not.
5. **Export still gets vectors.** The scene graph is plain data, so one function writes it to Canvas and another writes it to an SVG string (PNG, SVG and PDF export all start from there).

The cost: we write axes, tick placement, label collision, legends, text measurement and HiDPI handling ourselves. `d3-scale` gives us nice ticks and `d3-format` / `d3-time` give the label formats, so the remaining work is layout. This is risk R4 in §11.

---

## 2. Module map

Each module owns one `src/` folder (the folders come from the issues' **Owns** lists). Arrows show allowed imports: a module may only import from modules to its right in this table, plus `src/spec`.

| Module    | Folder(s)                                                                                                            | Issue(s)                        | Pure?                                   | May import                  |
| --------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------- | --------------------------- |
| spec      | `src/spec/`                                                                                                          | #11                             | yes                                     | nothing                     |
| calc      | `src/calc/`, `calc/sql/`, `calc/table-calcs/`, `calc/lod/`, `calc/params/`                                           | #14, #22, #23, #24, #25         | yes                                     | spec                        |
| showme    | `src/showme/`                                                                                                        | #17                             | yes                                     | spec                        |
| compiler  | `src/compiler/`, `compiler/filters/`                                                                                 | #13, #21                        | yes                                     | spec, calc, showme          |
| data      | `src/data/`                                                                                                          | #12                             | no (owns the DuckDB worker)             | spec                        |
| render    | `src/render/`, `render/analytics/`, `render/analytics/forecast/`                                                     | #15, #29, #34                   | `buildScene` yes, the canvas backend no | spec, compiler (types only) |
| dashboard | `src/dashboard/layout/`, `dashboard/actions/`                                                                        | #27, #28                        | yes                                     | spec, compiler (types only) |
| workbook  | `src/workbook/`                                                                                                      | #18                             | yes, apart from file I/O                | spec                        |
| export    | `src/export/`                                                                                                        | #26                             | no (Blob, canvas)                       | spec, render                |
| ui        | `src/ui/` and its subfolders (`theme/`, `canvas/`, `marks/`, `filters/`, `calc-editor/`, `data-pane/`, `analytics/`) | #9, #16, #19, #20–#22, #25, #29 | no                                      | everything above            |
| viewer    | `src/viewer/`                                                                                                        | #30                             | no                                      | ui, workbook, data          |
| stories   | `src/stories/`                                                                                                       | #33 (stretch)                   | mostly                                  | spec, ui                    |
| server    | `server/`                                                                                                            | #32 (stretch)                   | no                                      | spec, compiler              |

Rules that keep parallel work safe:

- **Pure core, impure edge.** `spec`, `calc`, `showme`, `compiler`, `dashboard` and `render.buildScene` take values and return values. No DuckDB, no DOM, no clock (the current date is passed in), no randomness. That is what makes the compiler testable as "spec in, SQL and layout out".
- **Only `data` touches DuckDB.** Everyone else gets a `QueryEngine` interface or plain results.
- **Only `ui` holds state.** Modules never keep their own copy of the spec.
- **`src/spec` is the contract.** A wave 3 issue that needs a new spec field opens a PR against #11's folder; it does not add the field locally.
- **Enforce the import rules** with ESLint `no-restricted-imports` per folder. That is a root config change, so it is a follow-up for #7's owner.
- **Who runs the pipeline:** `src/ui/canvas/` (#19) wires compile → query → assemble → render. It is the only place that knows all four.

---

## 3. What #11's spec must contain (sketch)

The spec is the single source of truth: everything the user did that should survive save, undo or share. It holds **no** query results, selection, hover, scroll position or undo history.

```ts
// src/spec — sketch for #11. Ids are stable strings, never display names.
type Id = string;
type FieldId = Id;

interface Workbook {
  version: number; // bumped on every breaking change; see migrations below
  dataSources: DataSource[];
  parameters: Parameter[]; // workbook-global, single value (calculations.md §5)
  sheets: Sheet[];
  dashboards: Dashboard[];
  stories?: Story[]; // stretch (#33)
  order: Id[]; // tab order of sheets, dashboards and stories
}

interface DataSource {
  id: Id;
  name: string;
  connection:
    | { kind: 'file'; fileName: string; format: 'csv' | 'parquet' | 'json'; embedded: boolean }
    | { kind: 'server'; server: string; database: string; table: string; mode: 'live' | 'extract' }; // #32
  extractFilters: Filter[]; // step 1, applied when the DuckDB table is built
  dataSourceFilters: Filter[]; // step 2, applied to every sheet on this source
  transforms: Transform[]; // pivot, split, type change; never touch the raw file
  fields: Field[]; // columns + calcs + groups + bins + sets, one namespace
  hierarchies: { id: Id; name: string; levels: FieldId[] }[];
  // logical tables / relationships come later; keep room: tables?: LogicalTable[]
}

// The four separate properties from data-and-fields.md §4.
interface FieldBase {
  id: FieldId;
  name: string;
  dataType: 'string' | 'integer' | 'float' | 'boolean' | 'date' | 'datetime';
  role: 'dimension' | 'measure';
  kind: 'discrete' | 'continuous'; // default when dropped; strings and booleans: discrete only
  defaultAggregation: Aggregation;
  geoRole?: GeoRole;
  hidden?: boolean;
  aliases?: Record<string, string>;
}
type Field =
  | (FieldBase & { source: 'column'; column: string })
  | (FieldBase & { source: 'calc'; formula: string }) // AST is derived, never stored
  | (FieldBase & {
      source: 'group';
      of: FieldId;
      groups: { label: string; members: Scalar[] }[];
      includeOther: boolean;
    })
  | (FieldBase & { source: 'bin'; of: FieldId; size: number | { parameter: Id } })
  | (FieldBase & { source: 'set'; of: FieldId[]; def: SetDef });
// Measure Names / Measure Values are generated per sheet, not stored.

interface Pill {
  id: Id; // stable, so commands and table calcs can point at it
  field: FieldId;
  role?: 'dimension' | 'measure'; // override of the field default
  kind?: 'discrete' | 'continuous'; // override
  aggregation?: Aggregation; // measures only
  date?: { mode: 'part' | 'trunc'; level: DateLevel }; // discrete date part vs continuous value
  tableCalc?: TableCalc; // quick table calc on this pill
}

interface Sheet {
  id: Id;
  name: string;
  dataSourceId: Id;
  columns: Pill[]; // ordered; algebra is derived, never stored (vizql.md §7)
  rows: Pill[];
  pages: Pill[];
  filters: Filter[];
  layers: MarksLayer[]; // one per axis; dual axis = 2 layers
  sorts: Sort[];
  options: {
    showEmptyRows: boolean;
    showEmptyColumns: boolean;
    totals?: TotalsSpec;
    stack: 'auto' | 'on' | 'off';
  };
  analytics: AnalyticsItem[]; // #29
  hidden: { field: FieldId; values: Scalar[] }[]; // "Hide": render-level, not a filter
}

interface MarksLayer {
  id: Id;
  measurePillId?: Id; // which Rows/Columns measure this layer belongs to (dual axis)
  markType:
    | 'auto'
    | 'bar'
    | 'line'
    | 'area'
    | 'square'
    | 'circle'
    | 'shape'
    | 'text'
    | 'map'
    | 'pie'
    | 'gantt'
    | 'polygon';
  encodings: {
    color?: Pill;
    size?: Pill;
    shape?: Pill;
    path?: Pill;
    angle?: Pill;
    label: Pill[];
    detail: Pill[];
    tooltip: Pill[];
  };
}

interface Filter {
  id: Id;
  field: FieldId;
  aggregation?: Aggregation; // set => measure filter; 'none' => row-level filter on a measure
  stage: 'context' | 'dimension' | 'measure' | 'tableCalc'; // "Add to context" just changes this
  condition:
    | { kind: 'list'; values: Scalar[]; exclude: boolean; includeNull?: boolean }
    | { kind: 'range'; min?: Scalar; max?: Scalar; includeNull: boolean }
    | {
        kind: 'wildcard';
        mode: 'contains' | 'startsWith' | 'endsWith' | 'exact';
        pattern: string;
        exclude: boolean;
      }
    | {
        kind: 'relativeDate';
        unit: DateLevel;
        mode: 'previous' | 'this' | 'next' | 'lastN' | 'nextN' | 'toDate';
        n?: number;
        anchor?: string | { parameter: Id };
      }
    | {
        kind: 'topN';
        direction: 'top' | 'bottom';
        n: number | { parameter: Id };
        by: FieldId;
        aggregation: Aggregation;
      }
    | { kind: 'formula'; formula: string };
  origin?: { actionId: Id }; // a filter written by a dashboard action (#28)
}

// calculations.md §3.1: addressing is stored as explicit field ids; Table/Pane/Cell is UI sugar.
interface TableCalc {
  fn:
    | 'runningSum'
    | 'difference'
    | 'percentDifference'
    | 'percentOfTotal'
    | 'rank'
    | 'percentile'
    | 'movingAvg'
    | { formula: string };
  shorthand?:
    | 'tableAcross'
    | 'tableDown'
    | 'tableAcrossThenDown'
    | 'tableDownThenAcross'
    | 'paneAcross'
    | 'paneDown'
    | 'cell'
    | 'specific';
  addressing: FieldId[]; // ordered; the rest of the view's dims partition
  restartEvery?: FieldId;
  atLevel?: FieldId;
  sort?: { by: FieldId; aggregation?: Aggregation; direction: 'asc' | 'desc' };
  options?: Record<string, unknown>; // e.g. moving window size, rank variant
}

interface Dashboard {
  id: Id;
  name: string;
  size:
    | { mode: 'fixed'; width: number; height: number }
    | { mode: 'automatic' }
    | { mode: 'range'; min: Size; max: Size };
  root: LayoutNode; // tiled tree: containers and leaf items
  floating: {
    item: DashboardItem;
    x: number;
    y: number;
    width: number;
    height: number;
    z: number;
  }[];
  actions: Action[];
  deviceLayouts?: Partial<Record<'desktop' | 'tablet' | 'phone', DeviceOverride>>; // later; keep the slot
}
type Action =
  | {
      kind: 'filter';
      id: Id;
      name: string;
      sources: Id[];
      targets: Id[];
      runOn: 'hover' | 'select' | 'menu';
      fields: 'all' | { source: FieldId; target: FieldId }[];
      onClear: 'keep' | 'showAll' | 'excludeAll';
    }
  | {
      kind: 'highlight';
      id: Id;
      name: string;
      sources: Id[];
      targets: Id[];
      runOn: 'hover' | 'select' | 'menu';
      fields: 'all' | FieldId[];
    }
  | { kind: 'parameter' /* later */ }
  | { kind: 'set' /* later, Assign only */ }
  | { kind: 'url' /* later */ };
```

Also required in #11:

- **`version` and a migration hook.** `src/spec` exports `CURRENT_VERSION` and a registry type `Migration = { from: number; to: number; up(raw: unknown): unknown }`. The migrations themselves run in `src/workbook` on open (#18). Never edit an old migration.
- **Pure helpers** for every user action (`addPill`, `movePill`, `removePill`, `setAggregation`, `setKind`, `addFilter`, `setFilterStage`, `swapRowsColumns`, …). They take a `Workbook` and return a new one, sharing unchanged branches. The UI only changes the spec through these helpers.
- **Validation** beyond the schema: strings and booleans can't be continuous, Shape only takes a discrete pill, a table calc's addressing ids must be dimensions in the view. Return diagnostics, don't throw.
- **Ten example specs** matching vizql.md §5 (#13 turns each into a test).

---

## 4. Module interfaces

### 4.1 `data` (#12): files, DuckDB worker, field inference

```ts
// src/data
export interface QueryEngine {
  run(sql: string, opts?: { signal?: AbortSignal; tag?: string }): Promise<QueryResult>;
  registerFile(name: string, bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
export interface QueryResult {
  columns: { name: string; sqlType: string }[];
  rowCount: number;
  arrow: import('apache-arrow').Table; // zero-copy columns for assemble()
  elapsedMs: number;
}
export function createEngine(opts?: { bundle?: 'auto' | 'eh' | 'mvp' }): Promise<QueryEngine>;

/** Loads a file into table `ds_<id>` (applying extract filters) and view `dsv_<id>` (transforms). */
export function loadDataSource(
  engine: QueryEngine,
  file: File | { name: string; bytes: Uint8Array },
  existing?: DataSource,
): Promise<DataSource>;

/** Pure: DuckDB column types + a sample -> the four field properties (data-and-fields.md §6). */
export function inferFields(
  columns: { name: string; sqlType: string }[],
  sample: Record<string, unknown>[],
): Field[];

/** For `.dmwx`: the loaded table as Parquet bytes, and back. */
export function exportParquet(engine: QueryEngine, dataSourceId: Id): Promise<Uint8Array>;
```

Notes:

- Loading a local file **is** an extract in Tableau terms: the bytes are copied into a DuckDB table once (`CREATE TABLE ds_x AS SELECT … FROM read_csv(…) WHERE <extract filters>`). Every query then reads the columnar table, not the CSV.
- Transforms (pivot via `UNPIVOT`, split via `string_split`, type casts) live in a SQL view `dsv_<id>` over that table. Renames and aliases are spec-only and never reach SQL, because SQL uses field ids.
- After loading, the engine runs `SET enable_external_access = false` so a crafted workbook can't make DuckDB fetch URLs (risk R7).

### 4.2 `spec` (#11)

See §3. Exports the types, `schema` (zod), `toJSONSchema()`, `CURRENT_VERSION`, the `Migration` type, the pure helpers and `validate(workbook): Diagnostic[]`.

### 4.3 `calc` (#14, #22, #23, #24, #25)

```ts
// src/calc (#14): parse and check, no SQL
export function parse(source: string): { ast?: Expr; diagnostics: Diagnostic[] };
export type Level = 'constant' | 'row' | 'aggregate' | 'viewLod' | 'tableCalc'; // calculations.md §2.1
export interface Checked {
  ast: Expr;
  dataType: DataType;
  level: Level;
  refs: FieldId[];
  diagnostics: Diagnostic[];
}
export function check(ast: Expr, env: { fields: Field[]; parameters: Parameter[] }): Checked;
export const functionCatalog: FunctionDef[]; // name, signature, level rule, docs (editor autocomplete)
export interface Diagnostic {
  severity: 'error' | 'warning';
  message: string;
  from: number;
  to: number;
}

// src/calc/sql (#22): AST -> DuckDB SQL fragment
export function toSql(c: Checked, scope: SqlScope): SqlFragment; // scope maps FieldId -> quoted column / CTE column
export interface SqlFragment {
  sql: string;
  needs: { fixedLods: LodNode[]; viewLods: LodNode[] };
}

// src/calc/lod (#24): LOD node -> CTE plan
export function planLod(node: LodNode, view: { dims: FieldId[] }, scope: SqlScope): LodPlan;
export interface LodPlan {
  cteName: string;
  cteSql: string;
  stage: 'fixed' | 'viewLod';
  joinOn: FieldId[];
  valueColumn: string;
}

// src/calc/table-calcs (#23): post-query, on marks
export function evaluateTableCalcs(marks: MarkTable, calcs: ResolvedTableCalc[]): MarkTable;
export function resolveAddressing(
  tc: TableCalc,
  view: ViewDims,
): { addressing: FieldId[]; partitioning: FieldId[]; restartEvery?: FieldId };

// src/calc/params (#25): derived fields -> row-level SQL
export function groupToSql(f: GroupField, scope: SqlScope): string; // CASE … END
export function binToSql(f: BinField, scope: SqlScope, params: ParameterValues): string; // FLOOR(x / size) * size
export function setToCte(
  f: SetField,
  scope: SqlScope,
): { cteName: string; cteSql: string; stage: 'fixed' };
```

### 4.4 `compiler` (#13, #21): our VizQL

Two pure functions. `compile` decides _what to ask_. `assemble` turns the answers into a view.

```ts
// src/compiler
export interface CompileContext {
  workbook: Workbook;
  sheet: Sheet;
  now: string; // ISO date, for relative date filters; injected so tests are stable
  parameterValues: Record<Id, Scalar>;
  dialect: 'duckdb'; // 'postgres' later (#32)
}
export function compile(ctx: CompileContext): CompileResult;
export type CompileResult =
  { ok: true; plan: QueryPlan } | { ok: false; diagnostics: Diagnostic[] };

export interface QueryPlan {
  algebra: { x: AlgebraExpr; y: AlgebraExpr; z?: AlgebraExpr }; // derived from shelves (vizql.md §4)
  lod: FieldId[]; // every discrete field in the view
  queries: PlannedQuery[]; // usually 1; more for totals, Show Empty domains, Pages
  post: PostStep[]; // steps 8 and 9, in order
  markTypes: ResolvedMarkType[]; // per layer, after Automatic
}
export interface PlannedQuery {
  id: string;
  purpose: 'marks' | 'totals' | 'domain' | 'tableCalcTotal';
  sql: string;
  columns: { name: string; field?: FieldId; pill?: Id; role: 'dim' | 'measure' | 'grouping' }[];
}
export type PostStep =
  | { kind: 'unpivotMeasureValues'; measures: Id[] }
  | { kind: 'tableCalc'; calc: ResolvedTableCalc } // step 8
  | { kind: 'totals'; spec: TotalsSpec } // step 8 (values come from a 'totals' query)
  | { kind: 'forecast' | 'cluster'; spec: unknown } // step 8, stretch (#34)
  | { kind: 'tableCalcFilter'; filter: Filter }; // step 9: mask, never recompute

export function assemble(
  plan: QueryPlan,
  results: Record<string, QueryResult>,
  opts: { maxPanes: number; maxMarks: number },
): ViewModel;

export interface ViewModel {
  marks: MarkTable; // columnar: one entry per mark, plus a `visible` mask (step 9)
  layout: PaneLayout;
  layers: { markType: ResolvedMarkType; encodings: ResolvedEncodings }[];
  legends: LegendSpec[];
  warnings: Diagnostic[]; // e.g. "too many panes", "row-level ratio summed"
}
export interface PaneLayout {
  rowHeaders: HeaderNode[]; // nested tree, outer to inner
  colHeaders: HeaderNode[];
  panes: {
    row: number;
    col: number;
    marks: Uint32Array;
    xAxis?: AxisId;
    yAxis?: AxisId;
    layer: number;
  }[];
  axes: {
    id: AxisId;
    field: Id;
    orientation: 'x' | 'y';
    domain: [number, number] | [string, string];
    sharedBy: 'column' | 'row' | 'pane';
  }[];
}

// src/compiler/filters (#21)
export function placeFilters(sheet: Sheet, ds: DataSource): StagedPredicates; // filter -> stage + SQL/JS predicate
export function compileDomainQuery(
  ctx: CompileContext,
  field: FieldId,
  relevance: 'all' | 'relevant' | 'context',
): PlannedQuery; // filter cards
```

Inside `compile`, the SQL is built as a fixed chain of named CTE stages. #13 creates the chain with empty stages, and later issues fill in their own stage without reordering it. That is the extension point the #13 issue asks for:

```
src → dsf → ctx → fixed (FIXED LODs, sets, Top N) → rows (row-level calcs) → dimf → vlod (INCLUDE/EXCLUDE) → marks (GROUP BY, measure filters)
```

The full mapping to the 10 steps is in §6.

### 4.5 `showme` (#17)

```ts
// src/showme
export interface FieldSummary {
  field: FieldId;
  role: 'dimension' | 'measure';
  isDate: boolean;
  isGeo: boolean;
}
export interface Suggestion {
  chart: ChartId;
  enabled: boolean;
  score: number;
  requires: string;
  apply(sheet: Sheet, wb: Workbook): Sheet;
}
export function suggest(selected: FieldSummary[], sheet: Sheet, wb: Workbook): Suggestion[]; // ranked, best first

/** The Automatic mark type rule from vizql.md §3, used by the compiler. */
export function resolveMarkType(
  inner: { x?: PillInfo; y?: PillInfo },
  layer: MarksLayer,
): ResolvedMarkType;
```

### 4.6 `render` (#15, #29)

```ts
// src/render
export interface ChartTheme {
  categorical: string[];
  sequential: string[];
  diverging: string[];
  ink: string;
  grid: string;
  axis: string;
  font: string;
  monoFont: string;
  dpr: number;
}
export interface Scene {
  width: number;
  height: number;
  layers: SceneNode[];
} // plain data: rects, paths, text, groups
export function buildScene(
  view: ViewModel,
  theme: ChartTheme,
  size: { width: number; height: number },
  state: { selection: MarkKey[]; highlight: MarkKey[] },
): Scene; // pure

export interface Renderer {
  draw(scene: Scene): void;
  hitTest(x: number, y: number): { mark?: MarkKey; header?: HeaderKey; axis?: AxisId } | null;
  hitRect(r: Rect): MarkKey[];
  destroy(): void;
}
export function createCanvasRenderer(canvas: HTMLCanvasElement): Renderer;
export function sceneToSvg(scene: Scene): string;

// src/render/analytics (#29): step 10, from visible marks only
export function analyticsOverlays(view: ViewModel, items: AnalyticsItem[]): SceneNode[];
```

A `MarkKey` is the mark's tuple of dimension values (e.g. `["West", "2024-03"]`), not its index. That keeps selection by value, so it survives re-sorts and re-queries, and lets highlight match across sheets.

The renderer takes a `ChartTheme` argument rather than importing `src/ui/theme`. `src/ui/canvas` builds the theme from `tokens.ts` (#9), so render stays independent of the UI.

### 4.7 `ui` (#16, #19, #20–#22, #25, #29)

```ts
// src/ui/store
export interface AppState {
  workbook: Workbook; // the only persistent state
  activeId: Id; // sheet or dashboard on screen (not undoable)
  selection: Record<Id, MarkKey[]>; // per sheet; not undoable, not saved
  hover?: { sheet: Id; mark: MarkKey };
  history: History;
  dispatch(cmd: Command): void;
  undo(): void;
  redo(): void;
}
export interface Command {
  label: string; // "Add Region to Rows", shown in the undo tooltip
  mergeKey?: string; // same key within 500 ms => one undo step (slider drags, typing)
  apply(wb: Workbook): Workbook; // always built from src/spec helpers
}
export interface History {
  past: Snapshot[];
  future: Snapshot[];
} // Snapshot = { workbook, activeId, label }

// src/ui (drag and drop)
export function canDrop(
  field: FieldId | Pill,
  target: DropTarget,
  sheet: Sheet,
  wb: Workbook,
): 'yes' | 'no' | 'replace';
```

**Undo/redo is a snapshot stack, driven by commands.** Every `dispatch` stores the workbook _before_ and _after_ the command. Because the spec helpers share unchanged branches, a snapshot costs about as much as the parts that changed. This is simpler and safer than hand-written inverse operations: an undo can't come out subtly different from the state before the command. Rules from dashboards-sharing.md §5.1:

- History is per workbook. Undo restores `activeId` too, so it can jump back to the sheet where the change happened.
- Selection and hover are never in history. Filter changes made by actions are, because they change the spec.
- A command whose `apply` returns the same object (a drag dropped where it started) adds no step.
- History is not saved in the file.

It lives in `src/ui/store/` (#16's scope), but it imports nothing from React, so the viewer (#30) reuses it.

### 4.8 `dashboard` (#27, #28)

```ts
// src/dashboard/layout (#27)
export function solveLayout(
  d: Dashboard,
  viewport: Size,
): { item: DashboardItem; rect: Rect; z: number }[]; // pure
export function dropIntoTiled(
  root: LayoutNode,
  item: DashboardItem,
  target: { node: Id; edge: 'left' | 'right' | 'top' | 'bottom' },
): LayoutNode;

// src/dashboard/actions (#28)
export interface MarkEvent {
  kind: 'hover' | 'select' | 'menu' | 'clear';
  sheet: Id;
  marks: { key: MarkKey; values: Record<FieldId, Scalar> }[];
}
export function runActions(
  e: MarkEvent,
  wb: Workbook,
  dashboard: Id,
): { command?: Command; highlight: Record<Id, MarkKey[]> };
```

`runActions` runs actions in Tableau's order: parameter, set, filter, go to sheet, highlight, URL, and alphabetically by name within each type (dashboards-sharing.md §2.2). Filter actions return a **command** that writes `origin: { actionId }` filters (stage `dimension`) onto the target sheets, which then recompile. Highlight returns ephemeral state only: no query, the renderer just dims.

### 4.9 `workbook` (#18)

```ts
// src/workbook
export function serialize(wb: Workbook): string; // stable key order, so diffs are clean
export function open(json: string): { workbook?: Workbook; diagnostics: Diagnostic[] }; // parse → migrate → validate
export function migrate(raw: unknown): Workbook;
export function pack(wb: Workbook, data: Record<Id, Uint8Array>): Promise<Blob>; // .dmwx: workbook.json + data/<id>.parquet
export function unpack(blob: Blob): Promise<{ workbook: Workbook; data: Record<Id, Uint8Array> }>;
```

File types (dashboards-sharing.md §4.1): `.dmw` is spec only (like a workbook without data). `.dmwx` is a zip with the spec plus a Parquet copy of each loaded file (like a packaged workbook).

### 4.10 `export` (#26)

```ts
// src/export
export function exportPng(scene: Scene, scale?: number): Promise<Blob>;
export function exportSvg(scene: Scene): Blob;
export function exportCsv(view: ViewModel, opts?: { visibleOnly: boolean }): Blob; // matches the query result exactly
export function exportPdf(
  scenes: { title: string; scene: Scene }[],
  page: { size: 'a4' | 'letter'; orientation: 'portrait' | 'landscape' },
): Promise<Blob>;
```

Exports use the current state: filters, parameter values and selection as they are now.

---

## 5. Data flow: from a drag to pixels

```mermaid
flowchart TD
    A["Pointer drop<br/>Region → Rows"] --> B["canDrop() + spec helper<br/><small>src/ui · src/spec</small>"]
    B --> C["dispatch(Command)<br/><small>snapshot before/after → undo stack</small>"]
    C --> D["Zustand store: new Workbook<br/><small>revision++</small>"]
    D --> E["compile(ctx)<br/><small>src/compiler · pure</small>"]
    E --> E1["shelves → table algebra<br/>x, y, z"]
    E --> E2["filters → stages<br/><small>compiler/filters</small>"]
    E --> E3["calcs → SQL fragments, LOD CTEs<br/><small>calc · calc/sql · calc/lod</small>"]
    E1 & E2 & E3 --> F["QueryPlan<br/>SQL (CTE chain) + post steps"]
    F --> G["QueryEngine.run(sql)<br/><small>src/data → DuckDB-WASM Web Worker</small>"]
    G --> H["Arrow result<br/><small>one row per mark</small>"]
    H --> I["assemble(plan, results)<br/><small>src/compiler · pure</small>"]
    I --> I1["post steps: unpivot, table calcs,<br/>totals (step 8), table calc filters (step 9)<br/><small>calc/table-calcs</small>"]
    I1 --> I2["PaneLayout: headers, panes, axes"]
    I2 --> J["buildScene(view, theme, size)<br/><small>src/render · pure</small>"]
    J --> J1["analytics overlays (step 10)<br/><small>render/analytics</small>"]
    J1 --> K["Canvas renderer → pixels"]
    K -. "hover / click (hitTest)" .-> L["selection + highlight<br/><small>ephemeral, not undoable</small>"]
    L -. "redraw only" .-> J
    L -. "filter action → Command" .-> C
    C -. "undo / redo: swap snapshot" .-> D
```

Plain-text version:

```
 drop ─► canDrop ─► spec helper ─► Command ─► store (Workbook, rev n) ─┬─► undo stack (before/after)
                                                                     │
          ┌──────────────────────────────────────────────────────────┘
          ▼
   compile(ctx)                              [main thread, pure, < 5 ms]
     shelves ─► algebra x/y/z ─► LOD + measures
     filters ─► stages 1-7 (SQL)  │  8-9 (post steps)
     calcs   ─► SQL fragments, LOD CTEs
          │ QueryPlan { queries[], post[] }
          ▼
   QueryEngine.run(sql)                      [DuckDB-WASM in its Web Worker]
          │ Arrow table (one row per mark)          stale revision? ─► drop result
          ▼
   assemble(plan, results)                   [main thread, pure]
     unpivot Measure Values ─► table calcs, totals (8) ─► table calc filter mask (9)
     ─► PaneLayout (headers, panes, axes)
          │ ViewModel
          ▼
   buildScene(view, theme, size, selection)  [pure] ─► analytics overlays (10)
          │ Scene (plain data)
          ▼
   Canvas renderer ─► pixels                 hitTest ─► selection/highlight (redraw only)
                                                       └► filter action ─► Command ─► (top)
```

Details that matter:

- **Revisions, latest wins.** Each store change bumps a revision. A query result whose revision is older than the current one is dropped. In-flight queries for an outdated revision are cancelled where DuckDB-WASM allows it (`cancelSent` on the connection; verify, see Q6).
- **What reruns when.** A spec change reruns compile → query → assemble → scene. A resize reruns only scene. Hover and selection rerun only the draw. Highlight from another sheet reruns only the draw.
- **Compile errors don't blank the view.** If `compile` returns diagnostics (for example a broken calc), the last good view stays on screen with an error badge.
- **Dashboards** run one pipeline per sheet tile. A filter action is a spec change, so its target sheets recompile. Untouched sheets keep their results.

### 5.1 Worked example: vizql.md Ex 1 through the pipeline

Spec: Columns `[Category]`, Rows `[SUM(Sales)]`, markType `auto`.

1. Algebra: `x = Category` (O), `y = Sales` (Q). LOD = `{category}`.
2. `resolveMarkType`: inner x is O, inner y is Q, so the mark is **bar**.
3. SQL: `SELECT "category", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL` (inside the CTE chain; empty stages are left out).
4. `assemble`: 3 column tuples × 1 row tuple. `panes` = 1 × 3, each with one mark. One y axis shared by the row, with domain `[0, max(m0)]`.
5. `buildScene`: column headers, one y axis, three bars.

---

## 6. Filter order of operations: where each step runs

This implements [`recon/filters-analytics.md` §1.1](recon/filters-analytics.md) exactly. Every step reads only what the step above it left.

| #   | Step                                                                                                       | Where it runs                                     | Form                                                                                                                                                                                                                                  | Owner                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | Extract filters                                                                                            | When the DuckDB table is built                    | `CREATE TABLE ds_x AS SELECT … WHERE <extract filters>`. Changing them means reloading (like refreshing an extract).                                                                                                                  | `src/data` (#12), predicates from `compiler/filters` (#21)                                         |
| 2   | Data source filters                                                                                        | CTE `dsf`                                         | `WHERE` over `dsv_x` (the transformed view). Same for every sheet on the source.                                                                                                                                                      | `compiler/filters` (#21)                                                                           |
| 3   | Context filters                                                                                            | CTE `ctx`                                         | `WHERE` over `dsf`. Can be marked `MATERIALIZED` if profiling shows it helps.                                                                                                                                                         | `compiler/filters` (#21)                                                                           |
| 4   | Sets, Top N, conditional filters, **FIXED** LOD                                                            | CTEs over `ctx`, one per item; joined into `rows` | FIXED: `GROUP BY <fixed dims>` over `ctx`, `LEFT JOIN` back on those dims with `IS NOT DISTINCT FROM`. Top N / conditional / computed set: `GROUP BY <dim> … ORDER BY agg LIMIT n` (or `HAVING`) over `ctx`, producing a member list. | `calc/lod` (#24), `calc/params` (#25, sets), `compiler/filters` (#21, Top N)                       |
| 5   | Dimension filters (incl. action filters, set filters, row-level measure filters, filters on FIXED results) | CTE `dimf`                                        | `WHERE` over `rows`. Top N and set filters become `<dim> IN (SELECT … FROM step-4 CTE)`.                                                                                                                                              | `compiler/filters` (#21), `dashboard/actions` (#28) writes the action filters into the spec        |
| 6   | INCLUDE / EXCLUDE LOD (blending: not in v1)                                                                | CTEs over `dimf`, joined to `marks`               | INCLUDE: `GROUP BY view dims ∪ incl` over `dimf`, then aggregate up to view dims in a second CTE, join on view dims. EXCLUDE: `GROUP BY view dims − excl` over `dimf`, join to marks on the remaining dims.                           | `calc/lod` (#24)                                                                                   |
| 7   | Measure filters                                                                                            | CTE `marks`                                       | `HAVING` when no view-level LOD is joined. When a step 6 CTE is joined, an outer `WHERE` on the joined `marks` result instead, so the filter can see the LOD value.                                                                   | `compiler/filters` (#21)                                                                           |
| 8   | Table calcs, totals, forecasts, clusters                                                                   | `assemble` post steps, in JS                      | Table calcs: partition and order the marks in JS (§7.4). Totals: values come from a separate `totals` query (§7.5), placed in JS. Forecast and clusters: JS (#34, stretch).                                                           | `calc/table-calcs` (#23), `compiler` (#13) for totals placement, `render/analytics/forecast` (#34) |
| 9   | Table calc filters                                                                                         | `assemble` post step, in JS                       | Sets `visible = false` on marks. **Never** recomputes step 8.                                                                                                                                                                         | `compiler/filters` (#21)                                                                           |
| 10  | Trend lines, reference lines                                                                               | `render/analytics`                                | Computed from marks where `visible = true`, per scope (table, pane, cell).                                                                                                                                                            | `render/analytics` (#29)                                                                           |
| —   | Hide                                                                                                       | `buildScene`                                      | Not a filter. Drops marks from drawing only, after step 10.                                                                                                                                                                           | `render` (#15)                                                                                     |

Open points inherited from the recon (Q1, Q2 in §12): the order _inside_ step 4, and blending. Until checked, step 4 items all read from `ctx` and don't see each other, which matches the "same input" reading in the recon.

### 6.1 Compiled SQL example

The sheet, on the `orders` fixture (#8):

- Columns: `MONTH(order_date)` as a continuous date (truncation). Rows: `SUM(sales)` with a quick table calc **Running total**, Compute using Table (across). Color: `region`.
- Calc field `Customer Sales` = `{FIXED [customer_name] : SUM([sales])}`.
- Filters:
  - `segment = 'Consumer'` added to **context** (step 3)
  - `Customer Sales` with "All values" (row level) `>= 500` (step 5, a dimension-stage filter on a FIXED result)
  - `category IN ('Furniture', 'Technology')` (step 5)
  - `SUM(sales) >= 100` (step 7)

What the order means here: `Customer Sales` is computed inside the Consumer context, but **before** the category filter. A customer's total includes their Office Supplies orders even though those rows are filtered out of the view (filters-analytics.md §2.2).

```sql
WITH
-- (1) extract filters were applied when ds_orders was created; dsv_orders adds transforms
dsf AS (                                        -- (2) data source filters: none on this source
  SELECT * FROM "dsv_orders"
),
ctx AS (                                        -- (3) context filters
  SELECT * FROM dsf
  WHERE "segment" = 'Consumer'
),
lod_fixed_1 AS (                                -- (4) {FIXED [customer_name] : SUM([sales])}
  SELECT "customer_name", SUM("sales") AS "v"
  FROM ctx
  GROUP BY "customer_name"
),
rows AS (                                       -- row-level calcs, incl. FIXED results
  SELECT ctx.*, f1."v" AS "c_customer_sales"
  FROM ctx
  LEFT JOIN lod_fixed_1 AS f1
    ON ctx."customer_name" IS NOT DISTINCT FROM f1."customer_name"
),
dimf AS (                                       -- (5) dimension filters
  SELECT * FROM rows
  WHERE "category" IN ('Furniture', 'Technology')
    AND "c_customer_sales" >= 500
),
-- (6) no INCLUDE/EXCLUDE in this sheet
marks AS (                                      -- aggregate to the view LOD
  SELECT
    "region",
    date_trunc('month', "order_date") AS "d_month",
    SUM("sales") AS "m_sum_sales"
  FROM dimf
  GROUP BY ALL
  HAVING SUM("sales") >= 100                    -- (7) measure filter
)
SELECT * FROM marks
ORDER BY "region", "d_month";
```

Step 8 then runs in `assemble`:

```ts
// RUNNING_SUM(SUM(sales)), Table (across): address d_month, partition by region
evaluateTableCalcs(marks, [
  {
    id: 'tc_0',
    fn: 'runningSum',
    input: 'm_sum_sales',
    addressing: ['d_month'],
    partitioning: ['region'],
    order: [{ column: 'd_month', direction: 'asc' }],
  },
]);
```

The integration test for this sheet also runs the window-function version in DuckDB as an oracle and checks the JS result against it:

```sql
SELECT *, SUM("m_sum_sales") OVER (
  PARTITION BY "region" ORDER BY "d_month" ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
) AS "tc_0" FROM marks;
```

Checked with the DuckDB CLI on `fixtures/orders.csv` from #8: the query returns 5 marks (North 2023-07 145.00, North 2024-01 1,250.00, West 2023-06 1,798.00, West 2024-05 143.20, West 2024-12 290.00), and the oracle's running totals are 145.00 → 1,395.00 for North and 1,798.00 → 1,941.20 → 2,231.20 for West. Those numbers can seed the #21/#23 test for this sheet once the fixture merges.

Notes on the generated SQL:

- Real output quotes every identifier and names columns by field or pill id (`"f_3"`, `"p_7_sum"`). Display names never reach SQL. The example uses readable names.
- Literals are never pasted into SQL by hand. One `literal(value, dataType)` helper escapes strings (`'` → `''`), formats dates as `DATE '2024-02-29'` and rejects non-finite numbers. Most filters are built from spec values, not typed text, but parameters and list filters come from files that could be crafted (R7).
- `IS NOT DISTINCT FROM` on LOD joins, because a null dimension value is its own group (fixtures README) and must join to its own LOD row.
- Stages with nothing in them are left out of the output, so simple sheets get simple SQL. Tests compare the SQL text after whitespace normalisation, so empty stages must not show up.

---

## 7. Calc compilation strategy

### 7.1 Type and level checking (#14)

Every AST node gets `(dataType, level)` using calculations.md §2.1. Errors use Tableau-style wording with our own text, and carry character positions for the editor:

- row mixed with aggregate in one operator, function or `IF`
- an aggregate of an aggregate
- a table calc function with a row-level argument
- an LOD dimension that isn't row-level, or a table calc inside an LOD

### 7.2 Row-level and aggregate calcs (#22)

- **Row-level** calcs become a SQL expression in a projection. Where they go in the CTE chain depends on what they read: a calc that only reads columns is computed in `dsf` (so a context filter on it works), and a calc that reads a FIXED result is computed in `rows`. Rule: **a calc's stage is the latest stage of anything it references.** One topological pass over the calc dependency graph gives each calc its stage.
- **Aggregate** calcs are compiled inline in the `marks` SELECT, at the view LOD. `SUM([Profit]) / SUM([Sales])` becomes `SUM("profit") / NULLIF(SUM("sales"), 0)`.
- Tableau semantics we enforce in SQL rather than trusting DuckDB defaults: division goes through `NULLIF(den, 0)` so `x/0` is NULL; `/` on integers is float division (DuckDB's `/` already is, integer `DIV` maps to `//`); `IF` with a NULL condition falls to `ELSE` (SQL `CASE` already does this); `ZN`, `IFNULL`, `ISNULL` map to `COALESCE` / `IS NULL`; `ATTR(x)` becomes `CASE WHEN MIN(x) IS NOT DISTINCT FROM MAX(x) THEN MIN(x) END` (with `*` shown by the renderer for the mixed case).
- Date functions map to DuckDB's `date_part`, `date_trunc`, `date_diff` (DuckDB's `date_diff` counts boundaries, matching `DATEDIFF`). Week start is a data source setting passed in, default Sunday.

### 7.3 LOD expressions (#24)

- **FIXED** (and table-scoped `{ AGG(x) }`): a CTE grouped at the fixed dims over `ctx`, left-joined back to rows. The result is row-level, so it can be a dimension, can be filtered at step 5, and summing it multiplies by rows (calculations.md §4.2 pitfall, expected behavior). Table-scoped FIXED is a one-row CTE, cross-joined.
- **INCLUDE**: depends on the view. A CTE at `view dims ∪ include dims` over `dimf`, then a second CTE that applies the view's aggregation (`AVG` in `AVG({INCLUDE …})`) up to the view dims, joined into `marks` on view dims. Joining it into rows instead would multiply values.
- **EXCLUDE**: a CTE at `view dims − exclude dims` over `dimf`, joined into `marks` on the dims that are left. Any view aggregation of it gives the same value (`MIN` is used).
- **Nested LODs** compile inside out. Each inner LOD becomes its own CTE before the outer one.
- An LOD dim that isn't in the source columns (a group, a bin, a row calc) is computed at its own stage first, so it is available to `GROUP BY`.

### 7.4 Table calculations (#23): decided, **JS post-query step**

Table calcs run in `assemble`, on the mark table, not as SQL window functions. Reasons:

1. **They work on marks, not rows**, and the marks are already in memory after step 7. A view has thousands of marks, not millions. A pass over them in JS is cheap.
2. **Addressing and partitioning are the hard part**, not the arithmetic. Specific Dimensions, "at the level", "restarting every" and a custom sort order (calculations.md §3.1) are easy to express as "group by these keys, sort by those" in JS. In SQL they would mean generating a different `OVER (…)` clause for each, and nested table calcs (a table calc of a table calc) would mean another query layer each.
3. **Step 9 needs the computed values to stay put.** A table calc filter only hides marks. In JS that is a `visible` mask on the same array. In SQL it would mean wrapping the window query in yet another query.
4. **One code path for live and extract later.** The same JS works whatever the database (#32).
5. **Testable without DuckDB.** The worked tables in calculations.md §3.3–3.5 become unit tests on plain arrays.

The one exception is **`TOTAL(expr)`**, which re-aggregates the _underlying rows_ of the partition (calculations.md §3.2). It compiles to a `tableCalcTotal` query: the same CTE chain through step 7, then the expression aggregated at the partition dims over the rows of surviving marks. `assemble` joins it back by partition key. `WINDOW_SUM` and the rest run on the marks in JS.

No densification in v1 (calculations.md §3.1). Table calcs see only marks that exist, and `LOOKUP` skips missing ones. This is stated in the UI's table calc help text and is risk R3.

SQL window functions are still used **in tests**, as the oracle that checks the JS results (§6.1).

### 7.5 Totals (step 8)

Tableau's "Automatic" totals re-aggregate the underlying rows, not the marks (filters-analytics.md §4.6), and they only include marks that survive the measure filter (§2.5). So:

```sql
survivors AS (SELECT <view dims> FROM marks),          -- marks after step 7
dimf_v AS (SELECT *, <view dim expressions> FROM dimf), -- e.g. date_trunc('month', order_date) AS d_month
totals AS (
  SELECT <view dims>, <aggregates>, GROUPING(<view dims>) AS g
  FROM dimf_v SEMI JOIN survivors USING (<view dims>)  -- only rows of surviving marks
  GROUP BY GROUPING SETS ((<outer dims>), ())          -- subtotals + grand total
)
```

Checked on `fixtures/orders.csv`: with `HAVING SUM(profit) > 0` at Region × Category, this gives per-region subtotals and a grand total of 13,532.75, the sales of the surviving marks only.

"Total using Sum/Avg/Min/Max" (the two-pass totals) are computed in JS over the marks instead.

### 7.6 Parameters, groups, bins, sets (#25)

- **Parameters** are constants. Their current value goes into SQL through `literal()`, so changing a parameter is a spec change and a recompile.
- **Groups** compile to `CASE … END`, **bins** to `FLOOR(x / size) * size`. Both are row-level and computed at the stage of their input field.
- **Sets**: a fixed set is an `IN (…)` list. A computed set (condition or Top N) is a step 4 CTE over `ctx`. In the view a set is the boolean `<dim> IN (SELECT … )`, shown as In/Out.
- **Hierarchies** are spec only. Drill down is a command that inserts the next level's pill after the current one.

---

## 8. Performance plan: 1M rows in under 1 second

The target (epic): a simple aggregate on 1M rows renders in under 1 s. That is measured from the store change to the frame being drawn, with the data already loaded.

| Stage        | Budget   | How                                                                                                                                                      |
| ------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| compile      | < 5 ms   | Pure string building. No work proportional to data.                                                                                                      |
| DuckDB query | < 600 ms | Columnar table built once at load time, never re-reading the CSV. `GROUP BY` on a few low-cardinality columns over 1M rows is the case to measure first. |
| transfer     | < 30 ms  | Arrow IPC from the worker. Results are one row per mark, so they are small.                                                                              |
| assemble     | < 50 ms  | Columnar marks (`Float64Array`, dictionary-encoded strings). Table calcs are O(n log n) for the sort.                                                    |
| scene + draw | < 50 ms  | Canvas 2D, batched by fill colour. One canvas per sheet.                                                                                                 |

Rules:

- **Load time is separate.** Reading a 136 MB CSV into DuckDB takes seconds, and that's fine: it happens once. `.dmwx` stores Parquet, which loads much faster. Show a progress bar.
- **Profile before caching** (epic rule). v1 has no result cache. The one optimisation from day one: if the same SQL is already in flight, reuse that promise.
- **Guard rails.** `assemble` refuses to lay out more than 2,500 panes or 100k marks and returns a warning with a "show anyway" option (data-and-fields.md §5.5). Unaggregated scatter plots of 1M points are out of scope for v1.
- **Threads.** Start with the single-threaded `eh` bundle. The multi-threaded one needs cross-origin isolation (COOP/COEP headers), which would break embedding web pages on dashboards (R5). Measure first.
- **Benchmark in CI.** `fixtures/scripts/generate-orders.js` makes the 1M file. A Playwright test (headless) loads it and times the pipeline with `performance.mark` around each stage. Every PR runs a 100k variant, and the 1M assert runs in #31.
- **Hit testing** uses a `d3-quadtree` built per draw. Hover never touches the query or the layout.

---

## 9. Testing strategy

| Layer                  | Test                                                                                                                                                                                                                                                   | Where                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| spec                   | Schema accepts all 10 example specs. Each helper has unit tests. Migrations: every old fixture opens on the current version.                                                                                                                           | `src/spec` (#11)                                     |
| compiler: unit         | One test per vizql.md §5 example: spec in, then (a) normalised SQL text and (b) the pane layout (header tree, pane count, axes) out. No database.                                                                                                      | `src/compiler` (#13)                                 |
| compiler: against data | Runs the generated SQL in DuckDB (the blocking Node build, as in `tests/unit/duckdb.test.ts`) on `fixtures/orders.csv`, runs `assemble`, and compares with `fixtures/expected/*.json`, money within 0.005.                                             | `src/compiler` (#13), later `compiler/filters` (#21) |
| order of operations    | Each filters-analytics.md §2 example (Top N before dimension filter, FIXED vs EXCLUDE, percent of total with dimension vs table calc filter, running total with date filter, measure filter vs totals) is a test with its expected row count or value. | `compiler/filters` (#21)                             |
| calc                   | 100+ parse/check cases including error messages and positions. Every calculations.md worked table (§2.3, §3.3–3.5, §4.2–4.4, §5–8) is a golden test, built from inline `VALUES` data.                                                                  | `src/calc` (#14, #22–#25)                            |
| table calcs            | JS results compared with DuckDB window functions as an oracle, on generated mark tables.                                                                                                                                                               | `calc/table-calcs` (#23)                             |
| showme                 | One test per rule row, plus the Automatic mark table.                                                                                                                                                                                                  | `src/showme` (#17)                                   |
| render                 | `buildScene` snapshot tests (the scene is plain JSON) in Vitest. One headless Playwright screenshot per mark type, light and dark.                                                                                                                     | `src/render` (#15)                                   |
| ui                     | Playwright (headless): drag, reorder, remove, undo, redo, pill menus. `canDrop` unit tests.                                                                                                                                                            | `src/ui` (#16)                                       |
| workbook               | Save → open gives a deep-equal spec. `.dmwx` round trip gives the same query results.                                                                                                                                                                  | `src/workbook` (#18)                                 |
| end to end             | The epic's definition of done, plus the 1M-row timing.                                                                                                                                                                                                 | `tests/e2e` (#31)                                    |

All browser tests run with `headless: true`. Screenshots go on the PR, never into a window on someone's screen.

---

## 10. Build order

Matches the epic's waves. The critical path is **#10 → #11 → #13 → #19**: nothing user-visible works until the compiler and the slice 1 wiring land.

| Wave    | Issues (parallel within a wave)                                                                                                                                                        | Exit criterion                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 2       | #10 (this), then #11                                                                                                                                                                   | Spec types, schema, helpers and examples merged            |
| 3       | #12 data, #13 compiler, #14 calc parser, #15 renderer (on mock `ViewModel`s), #16 editor shell, #17 Show Me, #18 workbook                                                              | Each module green on its own tests, against the spec types |
| 4       | #19 slice 1 first (wires 12+13+15+16), then #20 marks card, #21 filters + order of operations, #22 calc to SQL, #26 export; then #23 table calcs, #24 LOD, #25 params/sets/groups/bins | Each feature end to end with tests                         |
| 5       | #27 dashboards, #28 actions, #29 analytics pane, #30 viewer link, then #31 definition of done                                                                                          | The v1 e2e test passes, 1M rows under 1 s                  |
| stretch | #32 server, #33 stories, #34 forecasting and clustering                                                                                                                                | —                                                          |

To keep wave 3 unblocked without the real pieces:

- #15 builds against hand-written `ViewModel` fixtures, so it doesn't wait for #13.
- #13 only needs `fixtures/` (#8) and the spec. It doesn't wait for #12, because its tests run DuckDB directly in Node.
- #16 can show the spec in a debug panel, so it doesn't wait for the renderer.
- #19 is the first time the parts meet. Expect interface fixes there, made as PRs to their owners' folders.

---

## 11. Risks

| #   | Risk                                                                                                                                                                                                    | Impact                                                                       | Mitigation                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | **Shelf → algebra rules are partly unverified**: nest vs cross by default, a discrete pill after a continuous one, Show Empty padding (vizql.md, data-and-fields.md §5.5).                              | Wrong headers or panes in less common layouts.                               | All inference lives in one function (`deriveAlgebra`) with a test per rule. Unsupported layouts give a clear diagnostic instead of a guess. Check the unverified cases in a real Tableau install before #13 closes.                        |
| R2  | **Order inside step 4 and blending's position are unverified.**                                                                                                                                         | Top N combined with FIXED can disagree with Tableau.                         | Step 4 items read from `ctx` only. The §2 examples become tests. Revisit once checked (Q1).                                                                                                                                                |
| R3  | **No densification in v1.** Tableau fills in missing marks for some table calcs.                                                                                                                        | `LOOKUP` and `RUNNING_SUM` differ from Tableau on sparse data.               | Documented in the UI. The pipeline has room for a densify post step before table calcs later.                                                                                                                                              |
| R4  | **Own renderer is real work**: axes, tick layout, label collision, legends, text measurement, HiDPI, accessible fallback.                                                                               | #15 is larger than a chart-library wrapper, and the slice 1 date could slip. | Scene graph kept as data, so it's snapshot-testable. v1 mark types only. `d3-scale` for ticks. Every chart has the "View data" table (also the colour relief rule in design.md).                                                           |
| R5  | **DuckDB-WASM limits**: the scaffold pins a dev build (`1.33.1-dev57.0`); wasm32 memory tops out around 4 GB; threads need cross-origin isolation, which conflicts with web page objects on dashboards. | Crashes on big files, upgrade churn, or no threads.                          | Single-thread bundle first. Measure the 1M case early (in #12, not #31). Pin and upgrade on purpose. Show a friendly error on out-of-memory.                                                                                               |
| R6  | **Spec churn.** Every wave 3 module codes against #11.                                                                                                                                                  | Merge conflicts and rework across 7 parallel PRs.                            | Spec changes only through #11's folder. `version` and migrations from day one. Additive changes preferred; a breaking change needs a migration in the same PR.                                                                             |
| R7  | **Crafted workbooks.** A shared `.dmw` is untrusted input that turns into SQL running in the viewer's browser. DuckDB can read URLs and local registered files.                                         | Data exfiltration from a viewer's loaded files through a malicious workbook. | Validate every file against the schema on open. Never paste spec strings into SQL: `literal()` and quoted ids only. Calc formulas go through our parser, never raw SQL. `SET enable_external_access = false` after loading. No `RAWSQL_*`. |
| R8  | **Semantics gaps between Tableau and DuckDB**: null handling, division by zero, week start, string collation, `ATTR` `*`.                                                                               | Off-by-a-bit answers that users notice.                                      | Wrap semantics in the calc SQL layer (§7.2) rather than relying on DuckDB defaults. The fixtures' rules (nulls last, code-point sort) are tested.                                                                                          |
| R9  | **Pane and mark explosion** from crossing high-cardinality fields.                                                                                                                                      | Frozen tab.                                                                  | Guard rails in `assemble` (§8).                                                                                                                                                                                                            |
| R10 | **Pipeline glue has no single owner** beyond #19's `src/ui/canvas`.                                                                                                                                     | Cross-sheet concerns (dashboards, viewer) re-implement wiring.               | #19 exposes one `useSheetView(sheetId)` hook that #27 and #30 reuse.                                                                                                                                                                       |

## 12. Open questions for sign-off

| #   | Question                                                                                           | Proposal                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Order inside step 4 (Top N vs sets vs FIXED); does blending sit before INCLUDE/EXCLUDE?            | Same input (`ctx`) for all step 4 items; no blending in v1. Check in Tableau.                                                                                    |
| Q2  | Data model scope for v1: single table, joins/unions, or relationships?                             | Single table per data source in v1. Joins and unions next, relationships later. The spec keeps room for logical tables (data-and-fields.md §6.5).                |
| Q3  | Where does the data for a **read-only viewer link** (#30) come from? There's no server in v1.      | The link points at a `.dmwx` URL (`/view?src=<url>`), hosted anywhere static. Spec-only links (`#spec=<compressed>`) only work for sample data. Needs your call. |
| Q4  | Spec schema tool: zod 4 (types + JSON Schema from one source) or hand-written types + JSON Schema? | zod 4, final call with #11.                                                                                                                                      |
| Q5  | Undo history in `src/ui/store` (as #16's scope says) or `src/workbook` (as the epic says)?         | `src/ui/store`, framework-free so the viewer can reuse it.                                                                                                       |
| Q6  | Does DuckDB-WASM query cancellation (`cancelSent`) work reliably in the version we pin?            | Verify in #12. If not, latest-wins by revision is enough for correctness.                                                                                        |
| Q7  | File extensions `.dmw` and `.dmwx`?                                                                | Yes, unless you prefer other names.                                                                                                                              |
| Q8  | Top N ties: include all tied members or cut at N?                                                  | Cut at N with a stable tie-break by member value, until checked in Tableau.                                                                                      |

---

## Appendix: module dependency graph

```mermaid
flowchart LR
    spec["spec<br/>#11"]
    calc["calc<br/>#14 #22–#25"] --> spec
    showme["showme<br/>#17"] --> spec
    compiler["compiler<br/>#13 #21"] --> calc & showme & spec
    data["data<br/>#12"] --> spec
    render["render<br/>#15 #29 #34"] -. types .-> compiler
    render --> spec
    dashboard["dashboard<br/>#27 #28"] --> spec
    dashboard -. types .-> compiler
    workbook["workbook<br/>#18"] --> spec
    export["export<br/>#26"] --> render
    ui["ui<br/>#16 #19 #20…"] --> compiler & data & render & dashboard & workbook & export & showme
    viewer["viewer<br/>#30"] --> ui & workbook & data
```
