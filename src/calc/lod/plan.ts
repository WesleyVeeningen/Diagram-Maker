// Level of detail expressions as CTEs (architecture.md §6, §7.3; calculations.md §4).
//
// A calc compiles an LOD to a column name made from what it computes (token.ts). The
// planner turns those names into CTEs and joins, in the step of the order of operations
// each one belongs to:
//
//   FIXED             step 4: GROUP BY its dims over ctx, LEFT JOINed into the rows stage,
//                     so it is a row-level column for everything after it
//   INCLUDE, EXCLUDE  step 6: GROUP BY (view dims ∪ / − its dims) over dimf, so it sees the
//                     dimension filters
//
// INCLUDE and EXCLUDE only have a value inside an aggregate, like AVG({INCLUDE ...}). How
// that aggregate reads them depends on what else it reads:
//
// - Only LODs (and constants): the aggregate runs over the LOD's own rows, one per
//   combination of its dims. AVG({INCLUDE [Category] : SUM([Sales])}) is the average of the
//   category totals, however many rows each category has, and SUM({EXCLUDE [Year] : ...})
//   is the one value the mark gets, not that value times its rows.
// - Fields too, like SUM([Sales] - {EXCLUDE ...}): the LOD is joined to every row on its
//   dims and the aggregate runs over the rows.
//
// LODs nest: the dims of an INCLUDE or EXCLUDE are relative to the LOD around it, or to the
// view at the top. An LOD inside a FIXED runs over ctx like the FIXED does.
import type { CallExpr, Expr, LodExpr } from '../ast.ts';
import { check, type Checked } from '../checker.ts';
import { findFunction } from '../functions.ts';
import { parse } from '../parser.ts';
import { CalcSpanError } from '../sql/functions.ts';
import { quoteId } from '../sql/quote.ts';
import {
    checkEnv,
    exprToSql,
    formulaToSql,
    type NodeTranslator,
    type SqlScope,
} from '../sql/toSql.ts';
import { fixedKeysIn, fixedNames, lodToken } from './token.ts';

// One dimension of a level of detail: SQL over the rows, and the field it reads when it is
// a field or a date part or truncation of one, like YEAR([Order Date]) ('part:year')
export interface LodDim {
    sql: string;
    field?: string;
    // 'part:<part>' or 'trunc:<level>'; undefined for the field as it is
    date?: string;
}

export interface Cte {
    name: string;
    sql: string;
}

// The parts of the compiler's query stages (src/compiler/stages.ts) LODs fill in
export interface LodStages {
    // Step 4 CTEs, over ctx
    fixed: Cte[];
    // The rows stage: FIXED results joined to every row
    rowColumns: string[];
    rowJoins: string[];
    // Step 6 CTEs, over dimf
    viewLod: Cte[];
}

// The relation each step reads, asked for when it's needed, since stages appear as they fill
export interface LodRelations {
    fixed(): string;
    view(): string;
}

// Where an LOD runs: step 4 (over ctx) or step 6 (over dimf)
type Step = 'fixed' | 'view';

// Stands in for the step 6 input until every stage before it is known (finish()). It has a
// NUL, which no user text can put in the SQL (quote.ts refuses it).
const VIEW_INPUT = '\u0000view\u0000';

const KEY = (index: number) => quoteId(`$k${index}`);
const VALUE = quoteId('$value');

// A failure that isn't tied to one node of a formula
export class LodError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LodError';
    }
}

interface FixedDefinition {
    checked: Checked;
    node: LodExpr;
}

// A planned INCLUDE or EXCLUDE (or an aggregate over them): a CTE with one row per
// combination of `dims`, keyed "$k0", "$k1", ... in that order, with its value in "$value"
interface Planned {
    name: string;
    dims: LodDim[];
}

export class LodPlanner {
    private stages: LodStages;
    private relations: LodRelations;
    // The calc scope, without any LOD handling: LODs compile to their tokens
    readonly plain: SqlScope;
    // The same, remembering every FIXED it passes, so its token can be planned later
    readonly collecting: SqlScope;

    private definitions = new Map<string, FixedDefinition>();
    private fixedCtes = new Set<string>();
    private fixedRows = new Set<string>();
    private ctes = new Map<string, string>();
    private viewCtes: Cte[] = [];
    private count = 0;

    constructor(scope: SqlScope, stages: LodStages, relations: LodRelations) {
        this.stages = stages;
        this.relations = relations;
        this.plain = { ...scope, translate: undefined };
        this.collecting = {
            ...this.plain,
            translate: (expr, translator) => {
                if (expr.kind !== 'lod' || expr.type !== 'fixed') return undefined;
                const token = lodToken(expr, translator);
                const [key] = fixedKeysIn(token);
                if (!this.definitions.has(key)) {
                    this.definitions.set(key, { checked: translator.checked, node: expr });
                }
                return token;
            },
        };
    }

    // Remembers the FIXED LODs of a formula, so the tokens other code compiled can be planned
    collect(formula: string, fieldId?: string) {
        formulaToSql(formula, this.collecting, fieldId);
    }

    // --- FIXED (step 4) ---

    // Makes every FIXED column the SQL reads a column of the rows stage
    joinFixedIntoRows(sql: string) {
        for (const key of fixedKeysIn(sql)) this.fixedIntoRows(key);
    }

    private fixedIntoRows(key: string) {
        if (this.fixedRows.has(key)) return;
        this.fixedRows.add(key);
        const dims = this.fixedDims(key);
        // A FIXED whose dims read another FIXED joins after it
        for (const inner of fixedKeysIn(dims.join(' '))) this.fixedIntoRows(inner);
        this.stages.rowJoins.push(joinFixed(key, dims));
        this.stages.rowColumns.push(fixedNames(key).value);
    }

    // The dims of a FIXED as SQL over the rows, and its CTE in step 4
    private fixedDims(key: string): string[] {
        const definition = this.definitions.get(key);
        if (!definition) throw new LodError('A level of detail expression is missing.');
        const { checked, node } = definition;
        const dims = node.dims.map((dim) => this.dimOf(checked, dim));

        if (!this.fixedCtes.has(key)) {
            this.fixedCtes.add(key);
            const names = fixedNames(key);
            const sql = this.grouped(dims, checked, node.body, 'fixed', names.dim, names.value);
            this.stages.fixed.push({ name: names.cte, sql });
        }
        return dims.map((dim) => dim.sql);
    }

    // The token of a FIXED, remembered so it can be planned
    fixedToken(node: LodExpr, checked: Checked): string {
        return this.compile(checked, node, this.collecting);
    }

    // --- INCLUDE and EXCLUDE (step 6, or step 4 inside a FIXED) ---

    // The measure of a calc at the view's level of detail, as SQL for the marks SELECT. The
    // value comes from its own CTE, looked up by the view's dims.
    viewMeasure(formula: string, fieldId: string | undefined, view: LodDim[]): string {
        const parsed = parse(formula);
        if (!parsed.ast) throw new LodError('The formula has errors.');
        const checked = check(parsed.ast, checkEnv(this.plain, fieldId));
        const error = checked.diagnostics.find((diagnostic) => diagnostic.severity === 'error');
        if (error) throw new LodError(error.message);

        const sql = this.grouped(view, checked, checked.ast, 'view', KEY, VALUE);
        const name = this.addCte('view', 'lod_mark', sql);
        const lookup = `SELECT ${name}.${VALUE} FROM ${name}`;
        // One row for the whole view: ANY_VALUE keeps the marks query a single row
        if (view.length === 0) return `ANY_VALUE((${lookup}))`;
        // Its own SELECT item, so GROUP BY ALL groups by it: safe, since it only depends on
        // the view's dims (DuckDB refuses a correlated subquery inside an aggregate)
        const match = view
            .map((dim, i) => `${name}.${KEY(i)} IS NOT DISTINCT FROM ${dim.sql}`)
            .join(' AND ');
        return `(${lookup} WHERE ${match})`;
    }

    // An INCLUDE or EXCLUDE inside something at level `level`: a CTE at its own dims
    planViewLod(node: LodExpr, checked: Checked, level: LodDim[], step: Step): Planned {
        const own = node.dims.map((dim) => ({
            ...this.dimOf(checked, dim),
            ...this.fieldOf(dim),
        }));
        const dims =
            node.type === 'include'
                ? [...level, ...own.filter((dim) => !level.some((l) => sameDim(l, dim)))]
                : level.filter((l) => !own.some((dim) => excludes(dim, l)));
        const sql = this.grouped(dims, checked, node.body, step, KEY, VALUE);
        return { name: this.addCte(step, `lod_${node.type}`, sql), dims };
    }

    // An aggregate that only reads INCLUDE and EXCLUDE results, run over their rows: one per
    // combination of all their dims. Keyed by the dims it shares with `level`.
    planTupleAggregate(aggregate: string, lods: Planned[], level: LodDim[], step: Step): Planned {
        const all: LodDim[] = [];
        for (const lod of lods) {
            for (const dim of lod.dims) {
                if (!all.some((other) => other.sql === dim.sql)) all.push(dim);
            }
        }
        const at = (dim: LodDim) => `g.${quoteId(`$g${all.findIndex((d) => d.sql === dim.sql)}`)}`;
        const keys = all.filter((dim) => level.some((l) => l.sql === dim.sql));

        const combinations =
            all.length === 0
                ? 'SELECT 1'
                : `SELECT DISTINCT ${all.map((dim, i) => `${dim.sql} AS ${quoteId(`$g${i}`)}`).join(', ')}\n` +
                  `FROM ${this.input(
                      step,
                      all.map((dim) => dim.sql),
                  )}`;
        const select = [
            ...keys.map((dim, i) => `${at(dim)} AS ${KEY(i)}`),
            `${aggregate} AS ${VALUE}`,
        ];
        const joins = lods.map((lod) => joinOn(lod.name, lod.dims.map(at)));
        let sql = `SELECT ${select.join(', ')}\nFROM (${combinations}) AS g`;
        sql += joins.map((join) => `\n${join}`).join('');
        if (keys.length > 0) sql += '\nGROUP BY ALL';
        return { name: this.addCte(step, 'lod_agg', sql), dims: keys };
    }

    // --- Shared ---

    // SELECT dims, value FROM the step's input, grouped by the dims. `root` is an aggregate.
    grouped(
        dims: LodDim[],
        checked: Checked,
        root: Expr,
        step: Step,
        key: (index: number) => string,
        value: string,
    ): string {
        const run = new Run(this, dims, step);
        const sql = this.compile(checked, root, run.scope);
        const select = [...dims.map((dim, i) => `${dim.sql} AS ${key(i)}`), `${sql} AS ${value}`];
        const texts = [...dims.map((dim) => dim.sql), sql, ...run.joins];
        let query = `SELECT ${select.join(', ')}\nFROM ${this.input(step, texts)}`;
        query += run.joins.map((join) => `\n${join}`).join('');
        if (dims.length > 0) query += '\nGROUP BY ALL';
        return query;
    }

    // The relation SQL in this step reads. FIXED columns the texts read are joined to it in
    // step 4; in step 6 they are already columns of the rows.
    input(step: Step, texts: string[]): string {
        const keys = fixedKeysIn(texts.join(' '));
        if (step === 'view') {
            keys.forEach((key) => this.fixedIntoRows(key));
            return VIEW_INPUT;
        }
        const joins: string[] = [];
        const joined = new Set<string>();
        const join = (key: string) => {
            if (joined.has(key)) return;
            joined.add(key);
            const dims = this.fixedDims(key);
            for (const inner of fixedKeysIn(dims.join(' '))) join(inner);
            joins.push(joinFixed(key, dims));
        };
        keys.forEach(join);
        return [this.relations.fixed(), ...joins].join('\n');
    }

    // One CTE per distinct query, in the step it belongs to
    addCte(step: Step, prefix: string, sql: string): string {
        const known = this.ctes.get(`${step}|${sql}`);
        if (known) return known;
        const name = `${prefix}_${++this.count}`;
        this.ctes.set(`${step}|${sql}`, name);
        const cte = { name, sql };
        if (step === 'fixed') {
            this.stages.fixed.push(cte);
        } else {
            this.stages.viewLod.push(cte);
            this.viewCtes.push(cte);
        }
        return name;
    }

    // Points the step 6 CTEs at their input, once every stage before them is known
    finish() {
        const input = this.relations.view();
        for (const cte of this.viewCtes) cte.sql = cte.sql.replaceAll(VIEW_INPUT, input);
    }

    // A dimension of an LOD as row-level SQL (FIXED results in it are tokens)
    private dimOf(checked: Checked, dim: Expr): LodDim {
        return { sql: this.compile(checked, dim, this.collecting) };
    }

    // The field a dim reads, when it is [Field], YEAR([Field]) and the like, DATEPART('part',
    // [Field]) or DATETRUNC('level', [Field]). The view's date pills compile to other SQL
    // than these functions, so dims are matched by field and date, not by SQL alone.
    private fieldOf(dim: Expr): { field?: string; date?: string } {
        if (dim.kind === 'field') return { field: this.fieldId(dim.name) };
        if (dim.kind !== 'call') return {};
        const [first, second] = dim.args;
        if (dim.args.length === 1 && first.kind === 'field' && datePartFunctions.has(dim.name)) {
            return { field: this.fieldId(first.name), date: `part:${dim.name.toLowerCase()}` };
        }
        const cut = { DATEPART: 'part', DATETRUNC: 'trunc' }[dim.name];
        if (cut && dim.args.length === 2 && first.kind === 'string' && second.kind === 'field') {
            return {
                field: this.fieldId(second.name),
                date: `${cut}:${first.value.toLowerCase()}`,
            };
        }
        return {};
    }

    fieldId(name: string): string | undefined {
        const lower = name.toLowerCase();
        const fields = this.plain.fields;
        const field =
            fields.find((candidate) => candidate.name === name) ??
            fields.find((candidate) => candidate.name.toLowerCase() === lower);
        return field?.id;
    }

    isCalc(name: string): boolean {
        const id = this.fieldId(name);
        return this.plain.fields.find((field) => field.id === id)?.source === 'calc';
    }

    compile(checked: Checked, expr: Expr, scope: SqlScope): string {
        const result = exprToSql(checked, expr, scope);
        if (result.ok) return result.sql;
        throw new CalcSpanError(result.diagnostics[0]?.message ?? 'Not a valid formula.', expr);
    }
}

// What an aggregate's argument reads, found while compiling it
interface ArgumentUse {
    lods: Planned[];
    // A field (not through an LOD) or a FIXED result: the aggregate must run over the rows
    readsRows: boolean;
}

// Compiling one aggregate expression at one level of detail: the joins it needs on top of
// its step's input
class Run {
    readonly scope: SqlScope;
    readonly joins: string[] = [];
    private planner: LodPlanner;
    private level: LodDim[];
    private step: Step;
    private joined = new Set<string>();
    private use: ArgumentUse | undefined;
    // Aggregate calls being compiled the usual way right now
    private plainCalls = new Set<Expr>();

    constructor(planner: LodPlanner, level: LodDim[], step: Step) {
        this.planner = planner;
        this.level = level;
        this.step = step;
        this.scope = { ...planner.plain, translate: (expr, t) => this.translate(expr, t) };
    }

    private translate(expr: Expr, translator: NodeTranslator): string | undefined {
        if (expr.kind === 'lod') {
            if (expr.type === 'fixed') {
                if (this.use) this.use.readsRows = true;
                return this.planner.fixedToken(expr, translator.checked);
            }
            // The checker only lets INCLUDE and EXCLUDE results into an aggregate
            if (!this.use) throw new CalcSpanError('INCLUDE and EXCLUDE must be aggregated.', expr);
            const lod = this.planner.planViewLod(expr, translator.checked, this.level, this.step);
            if (!this.use.lods.some((other) => other.name === lod.name)) this.use.lods.push(lod);
            return `${lod.name}.${VALUE}`;
        }
        if (expr.kind === 'field' && this.use && !this.planner.isCalc(expr.name)) {
            this.use.readsRows = true;
            return undefined;
        }
        if (expr.kind === 'call' && !this.plainCalls.has(expr)) {
            if (aggregatesViewLod(expr, translator.checked))
                return this.aggregate(expr, translator);
        }
        return undefined;
    }

    // An aggregate over INCLUDE or EXCLUDE results
    private aggregate(call: CallExpr, translator: NodeTranslator): string {
        const use: ArgumentUse = { lods: [], readsRows: false };
        this.use = use;
        this.plainCalls.add(call);
        let sql: string;
        try {
            // A fresh compile, so a calc inlined earlier is compiled (and seen) again
            sql = this.planner.compile(translator.checked, call, this.scope);
        } finally {
            this.use = undefined;
            this.plainCalls.delete(call);
        }

        if (use.readsRows) {
            for (const lod of use.lods) this.join(lod);
            return sql;
        }
        const tuples = this.planner.planTupleAggregate(sql, use.lods, this.level, this.step);
        this.join(tuples);
        // The same value on every row of the group
        return `ANY_VALUE(${tuples.name}.${VALUE})`;
    }

    private join(lod: Planned) {
        if (this.joined.has(lod.name)) return;
        this.joined.add(lod.name);
        this.joins.push(
            joinOn(
                lod.name,
                lod.dims.map((dim) => dim.sql),
            ),
        );
    }
}

// An aggregate function call (not MIN(a, b)) with an INCLUDE or EXCLUDE in its arguments
function aggregatesViewLod(call: CallExpr, checked: Checked): boolean {
    if (findFunction(call.name)?.category !== 'aggregate') return false;
    if (checked.info.get(call)?.level !== 'aggregate') return false;
    return call.args.some((arg) => checked.info.get(arg)?.level === 'viewLod');
}

// LEFT JOIN a CTE keyed "$k0", "$k1", ... on these expressions, null matching null (a null
// dimension value is its own group). With no keys it has one row: CROSS JOIN.
function joinOn(name: string, on: string[]): string {
    if (on.length === 0) return `CROSS JOIN ${name}`;
    const match = on.map((sql, i) => `${sql} IS NOT DISTINCT FROM ${name}.${KEY(i)}`);
    return `LEFT JOIN ${name} ON ${match.join(' AND ')}`;
}

function joinFixed(key: string, dims: string[]): string {
    const names = fixedNames(key);
    if (dims.length === 0) return `CROSS JOIN ${names.cte}`;
    const match = dims.map((sql, i) => `${sql} IS NOT DISTINCT FROM ${names.cte}.${names.dim(i)}`);
    return `LEFT JOIN ${names.cte} ON ${match.join(' AND ')}`;
}

// Date parts written as their own function: YEAR([Order Date]) is DATEPART('year', ...)
const datePartFunctions = new Set(['YEAR', 'QUARTER', 'MONTH', 'WEEK', 'DAY']);

// INCLUDE of a dim the level already has adds nothing
function sameDim(level: LodDim, dim: LodDim): boolean {
    if (level.sql === dim.sql) return true;
    return dim.field !== undefined && level.field === dim.field && level.date === dim.date;
}

// EXCLUDE of a field drops it from the level at any date level; EXCLUDE YEAR([Order Date])
// only drops the year
function excludes(dim: LodDim, level: LodDim): boolean {
    if (level.sql === dim.sql) return true;
    if (dim.field === undefined || level.field !== dim.field) return false;
    return dim.date === undefined || dim.date === level.date;
}
