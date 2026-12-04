// The path from a sheet to something the renderer can draw (architecture.md §5):
// compile → query (DuckDB worker) → assemble → renderer input. No React, no DOM.
//
// - Every update is a new revision. Only the latest revision may show its result; an
//   older query is aborted, and if its answer still arrives it is dropped.
// - Queries wait a few milliseconds before they start, so a burst of changes (undo held
//   down, a slider) runs one query instead of many.
// - Rows are remembered per data source and SQL. Undo, redo and swapping Rows and Columns
//   (same SQL, other layout) draw again without asking DuckDB.
// - A sheet that doesn't compile keeps its last good view; the diagnostics come with it.
// - Totals (#29) are a second query next to the marks. src/render/analytics places them
//   and computes the reference lines and trend lines before anything is drawn.
import { analyticsConstant } from '../../calc/params/index.ts';
import {
    assemble,
    compile,
    type PaneGrid,
    type QueryColumn,
    type Row,
} from '../../compiler/index.ts';
import { isAbortError } from '../../data/index.ts';
import { fromPaneGrid, type RenderInput } from '../../render/index.ts';
import {
    defaultParameterValue,
    prepareView,
    totalsStep,
    type AnalyticsResult,
} from '../../render/analytics/index.ts';
import type { CompileResult } from '../../compiler/index.ts';
import type { DataSource, Diagnostic, Parameter, Sheet } from '../../spec/index.ts';

// Where a reference line on a parameter goes: its number (#25's analyticsConstant), or for
// a date parameter on a time axis, its date as epoch ms
function parameterLine(parameter: Parameter, parameters: Parameter[]): number | null {
    const resolved = analyticsConstant(
        { source: 'parameter', parameter: parameter.id },
        parameters,
    );
    if (resolved?.ok) return resolved.value;
    return parameter.dataType === 'date' || parameter.dataType === 'datetime'
        ? defaultParameterValue(parameter)
        : null;
}

export interface View {
    sheetId: string;
    grid: PaneGrid;
    input: RenderInput;
    // The query's columns: which field (and date cut) each row value belongs to, so a
    // selected mark can be read back as field values (dashboard actions, #28)
    columns: QueryColumn[];
    // Reference lines, bands and trend lines to draw over the marks (#29)
    analytics: AnalyticsResult;
}

export interface ViewState {
    // empty: nothing on the shelves. loading: a query is running. ready: `view` is current.
    // invalid: the sheet doesn't compile. failed: DuckDB returned an error.
    phase: 'empty' | 'loading' | 'ready' | 'invalid' | 'failed';
    // The view on screen. While loading, invalid or failed, it is the last good one.
    view?: View;
    // Compile errors (invalid) or warnings (otherwise)
    diagnostics: Diagnostic[];
    error?: string;
    revision: number;
}

export interface PipelineOptions {
    query(sql: string, signal: AbortSignal): Promise<Row[]>;
    onChange(state: ViewState): void;
    debounceMs?: number;
}

export interface ViewPipeline {
    // parameters: the workbook's, whose current values calcs read (#22)
    // now: today, as an ISO date, for relative date filters (#21)
    update(sheet: Sheet, dataSource: DataSource, parameters?: Parameter[], now?: string): void;
    readonly state: ViewState;
    dispose(): void;
}

// How many results to remember per data source
const CACHE_SIZE = 32;

export function createViewPipeline(options: PipelineOptions): ViewPipeline {
    const debounceMs = options.debounceMs ?? 30;
    // Keyed by the data source object: a reload or a field change makes a new object, so
    // its old results can never be shown for it
    const cache = new WeakMap<DataSource, Map<string, Row[]>>();
    let state: ViewState = { phase: 'empty', diagnostics: [], revision: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: AbortController | undefined;
    let disposed = false;

    function set(next: Omit<ViewState, 'revision'>, revision: number) {
        if (disposed || revision !== state.revision) return;
        state = { ...next, revision };
        options.onChange(state);
    }

    function cached(dataSource: DataSource, sql: string): Row[] | undefined {
        const results = cache.get(dataSource);
        const rows = results?.get(sql);
        if (results && rows) {
            // Most recently used goes last
            results.delete(sql);
            results.set(sql, rows);
        }
        return rows;
    }

    function remember(dataSource: DataSource, sql: string, rows: Row[]) {
        let results = cache.get(dataSource);
        if (!results) cache.set(dataSource, (results = new Map()));
        results.set(sql, rows);
        if (results.size > CACHE_SIZE) results.delete(results.keys().next().value!);
    }

    // Stop whatever the previous revision was waiting for
    function cancelPending() {
        clearTimeout(timer);
        timer = undefined;
        running?.abort();
        running = undefined;
    }

    return {
        get state() {
            return state;
        },

        update(sheet, dataSource, parameters = [], now) {
            cancelPending();
            const revision = state.revision + 1;
            state = { ...state, revision };
            // Another sheet's view is no stand-in for this one
            const last = state.view?.sheetId === sheet.id ? state.view : undefined;

            // 1. Compile. Pure and fast, so it runs right away.
            const compiled = compile(sheet, dataSource, { parameters, now });
            if (!compiled.ok) {
                set({ phase: 'invalid', view: last, diagnostics: compiled.diagnostics }, revision);
                return;
            }
            const { sql, diagnostics } = compiled;
            if (sql === null) {
                set({ phase: 'empty', diagnostics }, revision);
                return;
            }
            const totalsSql = totalsStep(compiled.plan)?.sql ?? null;

            // 3. Assemble, place totals, compute analytics, adapt for the renderer
            const show = (rows: Row[], totalRows: Row[] | null, totalsError?: string) => {
                const grid = assemble(compiled, rows);
                const prepared = prepareView({
                    sheet,
                    input: withFullKeys(fromPaneGrid(grid, compiled.paneLayout), compiled),
                    compiled,
                    grid,
                    totalRows,
                    parameters,
                    parameterValue: (parameter) => parameterLine(parameter, parameters),
                });
                const view = {
                    sheetId: sheet.id,
                    grid,
                    columns: compiled.plan.columns,
                    ...prepared,
                };
                const warnings: Diagnostic[] = [...grid.warnings];
                if (totalsError) {
                    warnings.push({
                        severity: 'warning',
                        message: `Totals failed: ${totalsError}`,
                        path: ['totals'],
                    });
                }
                for (const message of prepared.analytics.warnings) {
                    warnings.push({ severity: 'warning', message, path: ['analytics'] });
                }
                set({ phase: 'ready', view, diagnostics: [...diagnostics, ...warnings] }, revision);
            };

            // 2. Query, unless this SQL already ran on this data
            const rows = cached(dataSource, sql);
            const totalRows = totalsSql === null ? null : cached(dataSource, totalsSql);
            if (rows && (totalsSql === null || totalRows)) {
                show(rows, totalRows ?? null);
                return;
            }
            set({ phase: 'loading', view: last, diagnostics }, revision);
            timer = setTimeout(async () => {
                const controller = new AbortController();
                running = controller;
                try {
                    // A failed totals query loses the totals, not the view
                    const totals =
                        totalsSql === null
                            ? null
                            : options.query(totalsSql, controller.signal).then(
                                  (result) => {
                                      remember(dataSource, totalsSql, result);
                                      return result;
                                  },
                                  (error: unknown) => {
                                      if (isAbortError(error)) throw error;
                                      console.error('Totals query failed:', error);
                                      return error instanceof Error
                                          ? error
                                          : new Error(String(error));
                                  },
                              );
                    // Awaited below; until then an abort mustn't surface as unhandled
                    totals?.catch(() => undefined);
                    const result = rows ?? (await options.query(sql, controller.signal));
                    remember(dataSource, sql, result);
                    const totalResult = await totals;
                    if (totalResult instanceof Error) show(result, null, totalResult.message);
                    else show(result, totalResult);
                } catch (error) {
                    // A newer revision took over: nothing to report
                    if (isAbortError(error) || revision !== state.revision) return;
                    console.error('View query failed:', error);
                    const message = error instanceof Error ? error.message : String(error);
                    set({ phase: 'failed', view: last, diagnostics, error: message }, revision);
                } finally {
                    if (running === controller) running = undefined;
                }
            }, debounceMs);
        },

        dispose() {
            disposed = true;
            cancelPending();
        },
    };
}

type Compiled = Extract<CompileResult, { ok: true }>;

// A mark's key is its dimension values. The renderer's default leaves out dimensions that
// draw no header or encoding: a continuous date on an axis, a field on Label or Tooltip.
// Those marks would then share one key, so selecting one selects them all and dashboard
// actions (#28) can't tell them apart. Every dimension the query groups by goes after the
// default fields, so keys that were already complete stay exactly as they were.
function withFullKeys(input: RenderInput, compiled: Compiled): RenderInput {
    const { encoding } = input;
    const { paneLayout, plan } = compiled;
    const base = [
        ...paneLayout.rows.headers.map((h) => h.column),
        ...paneLayout.columns.headers.map((h) => h.column),
        ...(encoding.color?.type === 'discrete' ? [encoding.color.field] : []),
        ...(encoding.shape ? [encoding.shape.field] : []),
        ...(encoding.detail ?? []),
        ...(encoding.path ? [encoding.path] : []),
    ];
    const missing = plan.lod.filter((column) => !base.includes(column));
    if (missing.length === 0) return input;
    return { ...input, encoding: { ...encoding, key: [...new Set([...base, ...missing])] } };
}
