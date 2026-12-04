// The compile side of table calcs (architecture.md §7.4). compile() asks the planner for
// the column of every pill that is a table calc: a quick table calc, or a calculated field
// that uses table calc functions. Once the layout is known (step 8, addTableCalcs), the
// planner works out each calc's addressing and partitioning and turns it into:
// - columns the marks query adds: the aggregate parts of a formula, like SUM([Sales])
// - TOTAL() values: the rows of the surviving marks, aggregated per partition and joined in
// - post steps that run the calcs in JS on the marks, before the Measure Values unpivot
import type { Expr } from '../ast.ts';
import { check, type Checked } from '../checker.ts';
import { findFunction } from '../functions.ts';
import { parse } from '../parser.ts';
import { toSql } from '../sql/index.ts';
import { calcScope, fieldSql, type Path, type Report } from '../../compiler/columns.ts';
import { aggregateSql, aggregationFits, quoteId } from '../../compiler/sql.ts';
import { relationBefore, type QueryStages } from '../../compiler/stages.ts';
import type {
    HeaderLevel,
    LayerLayout,
    PostStep,
    QueryColumn,
    ShelfLayout,
} from '../../compiler/types.ts';
import {
    findField,
    type Addressing,
    resolvePill,
    type Aggregation,
    type CalcField,
    type DataSource,
    type DataType,
    type Field,
    type Filter,
    type Parameter,
    type Pill,
    type ResolvedPill,
} from '../../spec/index.ts';
import { defaultAddressing, resolveAddressing, type ViewDimension } from './addressing.ts';
import { scalarFunctions } from './functions.ts';
import { quickDataType, quickExpression } from './quick.ts';
import type { OrderKey, ResolvedTableCalc, TcExpr } from './types.ts';

export interface TableCalcEnv {
    dataSource: DataSource;
    parameters: Parameter[];
    // False when measures are disaggregated: every row is a mark
    aggregate: boolean;
    report: Report;
}

// What addTableCalcs hands the planner once compile() has laid out the sheet
export interface TableCalcStage {
    stages: QueryStages;
    columns: QueryColumn[];
    post: PostStep[];
    layout: {
        columns: ShelfLayout;
        rows: ShelfLayout;
        pages: HeaderLevel[];
        layers: LayerLayout[];
    };
}

export interface TableCalcPlanner {
    // True when the pill shows a table calc, so its column comes from the planner
    handles(resolved: ResolvedPill): boolean;
    // The column a table calc pill reads. `plain` adds the column the pill would read
    // without its table calc, which is the input of a quick table calc.
    pillColumn(resolved: ResolvedPill, path: Path, plain: () => string | undefined): string;
    // Step 8: plan every table calc the pills asked for
    plan(stage: TableCalcStage): void;
    // Step 9: the column a table calc filter tests (#21), planned right away. `base` is the
    // filter field's aggregate, the input of a quick table calc. Undefined after an error.
    filterColumn(
        filter: Filter,
        path: Path,
        stage: TableCalcStage,
        base?: { name: string; dataType: DataType },
    ): { name: string; dataType: DataType } | undefined;
    // True when the field is a calculated field that uses table calc functions
    isTableCalcField(field: Field | undefined): boolean;
}

// A table calc pill, waiting for the layout
interface PendingPill {
    resolved: ResolvedPill;
    path: Path;
    column: string;
    // The plain column a quick table calc reads
    base?: string;
}

// Thrown while converting a formula; reported on the pill
class PlanError extends Error {}

const BASE_PREFIX = '$tc_';

export function createTableCalcPlanner(env: TableCalcEnv): TableCalcPlanner {
    const { dataSource, parameters, report } = env;
    const pending: PendingPill[] = [];
    const checkedCalcs = new Map<string, Checked | undefined>();

    // The checked formula of a calculated field, or undefined when it has errors
    function checkedCalc(field: CalcField): Checked | undefined {
        if (!checkedCalcs.has(field.id)) {
            const parsed = parse(field.formula);
            const checked = parsed.ast
                ? check(parsed.ast, {
                      fields: dataSource.fields,
                      parameters,
                      dataSourceName: dataSource.name,
                      fieldId: field.id,
                  })
                : undefined;
            const ok = checked && !checked.diagnostics.some((d) => d.severity === 'error');
            checkedCalcs.set(field.id, ok ? checked : undefined);
        }
        return checkedCalcs.get(field.id);
    }

    function isTableCalcField(field: Field | undefined): field is CalcField {
        return field?.source === 'calc' && checkedCalc(field)?.level === 'tableCalc';
    }

    // One builder for the pills and the filters, so they share inputs and TOTAL joins
    let builder: PlanBuilder | undefined;
    function builderFor(stage: TableCalcStage) {
        builder ??= new PlanBuilder(env, stage, checkedCalc, isTableCalcField);
        return builder;
    }

    return {
        handles(resolved) {
            return resolved.pill.tableCalc !== undefined || isTableCalcField(resolved.field);
        },

        pillColumn(resolved, path, plain) {
            const column = `${BASE_PREFIX}${resolved.pill.id}`;
            if (pending.some((item) => item.column === column)) return column;

            const item: PendingPill = { resolved, path, column };
            if (!isTableCalcField(resolved.field)) {
                if (resolved.role !== 'measure') {
                    report(
                        'error',
                        [...path, 'tableCalc'],
                        'Table calculations only apply to measures',
                    );
                }
                item.base = plain();
                if (!item.base) return column;
            }
            pending.push(item);
            return column;
        },

        plan(stage) {
            if (pending.length === 0) return;
            const builder = builderFor(stage);
            for (const item of pending) builder.addPill(item);
            // Before the Measure Values unpivot: each measure's calc runs on its own column
            stage.post.unshift(
                ...builder.steps.map((calc) => ({ kind: 'tableCalc' as const, calc })),
            );
        },

        filterColumn(filter, path, stage, base) {
            const field = findField(dataSource, filter.field);
            // The filter as a pill, so it plans like one
            const pill: Pill = {
                id: `filter:${filter.id}`,
                field: filter.field,
                role: 'measure',
                ...(filter.aggregation ? { aggregation: filter.aggregation } : {}),
                ...(filter.date ? { date: filter.date } : {}),
                ...(filter.tableCalc ? { tableCalc: filter.tableCalc } : {}),
            };
            const resolved = resolvePill(pill, dataSource);
            if (!resolved || (!base && !isTableCalcField(field))) return undefined;

            const builder = builderFor(stage);
            const before = builder.steps.length;
            const column = `${BASE_PREFIX}${pill.id}`;
            const ok = builder.addPill({ resolved, path, column, base: base?.name });
            if (!ok) return undefined;

            // With the other table calcs, before the unpivot and every table calc filter
            const steps = builder.steps.slice(before);
            const at = stage.post.findLastIndex((step) => step.kind === 'tableCalc') + 1;
            stage.post.splice(
                at,
                0,
                ...steps.map((calc) => ({ kind: 'tableCalc' as const, calc })),
            );

            let dataType: DataType = 'float';
            if (isTableCalcField(field)) {
                const type = checkedCalc(field)?.dataType;
                if (type && type !== 'null' && type !== 'unknown') dataType = type;
            }
            const quick = filter.tableCalc?.quick;
            if (quick)
                dataType = quickDataType(
                    quick,
                    dataType === 'float' && base ? base.dataType : dataType,
                );
            return { name: column, dataType };
        },

        isTableCalcField,
    };
}

// The partitions and order of one calc
interface Partitioning {
    partitionBy: string[];
    orderBy: OrderKey[];
}

class PlanBuilder {
    steps: ResolvedTableCalc[] = [];
    private env: TableCalcEnv;
    private stage: TableCalcStage;
    private dimensions: ViewDimension[];
    private checkedCalc: (field: CalcField) => Checked | undefined;
    private isTableCalcField: (field: Field | undefined) => field is CalcField;
    // Column names by SQL, so equal parts of formulas share a column
    private inputs = new Map<string, string>();
    private totals = new Map<string, string>();
    private nestedCalcs = new Map<string, string>();
    private sortColumns = new Map<string, string>();
    private hasTotalRows = false;
    // The compute path of the pill being planned, for errors in nested calcs
    private computePath: Path = [];

    constructor(
        env: TableCalcEnv,
        stage: TableCalcStage,
        checkedCalc: (field: CalcField) => Checked | undefined,
        isTableCalcField: (field: Field | undefined) => field is CalcField,
    ) {
        this.env = env;
        this.stage = stage;
        this.checkedCalc = checkedCalc;
        this.isTableCalcField = isTableCalcField;
        this.dimensions = viewDimensions(stage);
    }

    // False when the pill's table calc couldn't be planned (the error is reported)
    addPill({ resolved, path, column, base }: PendingPill): boolean {
        const tableCalc = resolved.pill.tableCalc;
        const compute = tableCalc?.compute ?? defaultAddressing(this.dimensions);
        const nested = tableCalc?.nested ?? {};
        const quick = tableCalc?.quick;
        const computePath = [...path, 'tableCalc', 'compute'];
        this.computePath = computePath;

        try {
            const partitioning = this.partitioning(compute, computePath);
            if (!partitioning) return false;

            // A calculated field that is itself a table calc
            if (this.isTableCalcField(resolved.field)) {
                const field = resolved.field;
                if (!quick) {
                    this.planField(field, compute, nested, partitioning, column);
                    return true;
                }
                const ownCompute = nested[field.id] ?? compute;
                const own = this.partitioning(ownCompute, computePath);
                if (!own) return false;
                const input = this.planField(field, ownCompute, nested, own);
                const expr = quickExpression(quick, { op: 'column', column: input });
                this.steps.push({ column, expr, ...partitioning });
                return true;
            }

            // A quick table calc on a plain measure
            if (!quick || !base) return false;
            const input: TcExpr = { op: 'column', column: base };
            const baseColumn = this.stage.columns.find((c) => c.name === base);
            const total =
                quick.type === 'percentOfTotal' && this.env.aggregate && baseColumn?.aggregation
                    ? this.total(baseColumn.sql, partitioning.partitionBy)
                    : undefined;
            const expr = quickExpression(quick, input, total);
            this.steps.push({ column, expr, ...partitioning });
            return true;
        } catch (error) {
            if (!(error instanceof PlanError)) throw error;
            this.env.report('error', path, error.message);
            return false;
        }
    }

    // Addressing → partition columns and order, with errors for dimensions not in the view
    private partitioning(compute: Addressing, path: Path): Partitioning | undefined {
        const resolved = resolveAddressing(compute, this.dimensions);
        for (const missing of resolved.missing) {
            const at = missing.index === undefined ? [missing.key] : [missing.key, missing.index];
            this.env.report(
                'error',
                [...path, ...at],
                `"${missing.ref.field}" is not a dimension in the view`,
            );
        }
        if (resolved.missing.length > 0) return undefined;

        const orderBy = resolved.addressing.flatMap((dimension) => dimension.order);
        // Specific Dimensions can order by a field's aggregate instead of the view order
        if (compute.using === 'specific' && compute.sort) {
            const sortColumn = this.sortColumn(compute.sort, path);
            if (!sortColumn) return undefined;
            orderBy.unshift({ column: sortColumn, direction: compute.sort.direction });
        }
        return {
            partitionBy: resolved.partitioning.map((dimension) => dimension.column),
            orderBy,
        };
    }

    // A column with the sort field's aggregate per mark
    private sortColumn(
        sort: { field: string; aggregation: Aggregation },
        path: Path,
    ): string | undefined {
        const { dataSource, parameters, report } = this.env;
        const field = findField(dataSource, sort.field);
        if (!field) {
            report('error', [...path, 'sort', 'field'], `Field "${sort.field}" doesn't exist`);
            return undefined;
        }
        let sql: string | undefined;
        if (sort.aggregation === 'agg') {
            const checked = field.source === 'calc' ? this.checkedCalc(field) : undefined;
            const compiled = checked
                ? toSql(checked, calcScope(dataSource, parameters))
                : undefined;
            if (compiled?.ok && compiled.level === 'aggregate') sql = compiled.sql;
        } else if (aggregationFits(sort.aggregation, field.dataType)) {
            const row = fieldSql(field, dataSource, [...path, 'sort'], report, [], parameters);
            if (row !== undefined) sql = aggregateSql(sort.aggregation, row, field.dataType);
        }
        if (sql === undefined) {
            report(
                'error',
                [...path, 'sort'],
                `Can't sort by ${sort.aggregation} of "${field.name}"`,
            );
            return undefined;
        }
        return this.named(this.sortColumns, sql, '$tcs');
    }

    // A calculated field that is a table calc, planned with its own addressing. Fields it
    // reads that are table calcs too run first, each with the addressing `nested` gives
    // it, or the addressing of the field that reads it.
    private planField(
        field: CalcField,
        compute: Addressing,
        nested: Record<string, Addressing>,
        partitioning: Partitioning,
        column?: string,
    ): string {
        const key = JSON.stringify([field.id, compute]);
        const known = this.nestedCalcs.get(key);
        if (known && !column) return known;

        const checked = this.checkedCalc(field);
        if (!checked) throw new PlanError(`"${field.name}" has errors in its formula`);
        if (!this.env.aggregate) {
            throw new PlanError(
                `"${field.name}" is a table calculation, so measures must be aggregated`,
            );
        }

        let expr: TcExpr;
        try {
            expr = this.convert(checked.ast, checked, { compute, nested, partitioning });
        } catch (error) {
            if (error instanceof PlanError && !error.message.startsWith('"')) {
                throw new PlanError(`"${field.name}": ${error.message}`);
            }
            throw error;
        }
        const output = column ?? `$tcf${this.nestedCalcs.size}`;
        if (!column) this.nestedCalcs.set(key, output);
        this.steps.push({ column: output, expr, ...partitioning });
        return output;
    }

    // --- Formula → table calc expression ---

    private convert(
        expr: Expr,
        checked: Checked,
        scope: {
            compute: Addressing;
            nested: Record<string, Addressing>;
            partitioning: Partitioning;
        },
    ): TcExpr {
        const level = checked.info.get(expr)?.level ?? 'constant';
        if (level !== 'tableCalc') return this.input(expr, checked);
        const convert = (child: Expr) => this.convert(child, checked, scope);

        switch (expr.kind) {
            case 'field': {
                const field = fieldByName(this.env.dataSource.fields, expr.name);
                if (!this.isTableCalcField(field)) throw new PlanError(`Can't read [${expr.name}]`);
                const compute = scope.nested[field.id] ?? scope.compute;
                const partitioning = this.partitioning(compute, this.computePath);
                if (!partitioning) throw new PlanError(`Can't address [${expr.name}]`);
                const column = this.planField(field, compute, scope.nested, partitioning);
                return { op: 'column', column };
            }
            case 'unary':
                return { op: 'unary', operator: expr.op, operand: convert(expr.operand) };
            case 'binary':
                return {
                    op: 'binary',
                    operator: expr.op,
                    left: convert(expr.left),
                    right: convert(expr.right),
                };
            case 'in':
                return {
                    op: 'in',
                    operand: convert(expr.operand),
                    values: expr.values.map(convert),
                    negated: expr.negated,
                };
            case 'if':
                return {
                    op: 'if',
                    branches: expr.branches.map((branch) => ({
                        condition: convert(branch.condition),
                        then: convert(branch.then),
                    })),
                    ...(expr.else ? { else: convert(expr.else) } : {}),
                };
            case 'case':
                return {
                    op: 'case',
                    subject: convert(expr.subject),
                    whens: expr.whens.map((when) => ({
                        value: convert(when.value),
                        then: convert(when.then),
                    })),
                    ...(expr.else ? { else: convert(expr.else) } : {}),
                };
            case 'call': {
                if (expr.name === 'TOTAL') {
                    const [arg] = expr.args;
                    if (checked.info.get(arg)?.level === 'tableCalc') {
                        throw new PlanError("TOTAL of a table calculation isn't supported yet");
                    }
                    const sql = this.sql(arg, checked);
                    return this.total(sql, scope.partitioning.partitionBy);
                }
                const args = expr.args.map(convert);
                const def = findFunction(expr.name);
                if (def?.category === 'tableCalc') {
                    if (expr.name !== 'PREVIOUS_VALUE' && args.some(usesPrevious)) {
                        throw new PlanError(`PREVIOUS_VALUE can't be used inside ${expr.name} yet`);
                    }
                    return { op: 'call', fn: expr.name, args };
                }
                if (scalarFunctions[expr.name]) return { op: 'call', fn: expr.name, args };
                throw new PlanError(`${expr.name} can't be used on a table calculation yet`);
            }
            default:
                throw new PlanError("This expression can't be used in a table calculation");
        }
    }

    // A part of a formula that the marks query can compute: a literal stays a value, any
    // other constant or aggregate becomes a column of the marks
    private input(expr: Expr, checked: Checked): TcExpr {
        switch (expr.kind) {
            case 'number':
            case 'string':
            case 'boolean':
            case 'date':
                return { op: 'value', value: expr.value };
            case 'null':
                return { op: 'value', value: null };
            case 'unary':
                if (expr.op === '-' && expr.operand.kind === 'number') {
                    return { op: 'value', value: -expr.operand.value };
                }
        }
        const sql = this.sql(expr, checked);
        return { op: 'column', column: this.named(this.inputs, sql, '$tci') };
    }

    // SQL for a part of a checked formula
    private sql(expr: Expr, checked: Checked): string {
        const info = checked.info.get(expr);
        const part: Checked = {
            ...checked,
            ast: expr,
            level: info?.level ?? 'constant',
            dataType: info?.dataType ?? 'unknown',
        };
        const result = toSql(part, calcScope(this.env.dataSource, this.env.parameters));
        if (!result.ok) throw new PlanError(result.diagnostics[0]?.message ?? "Can't compile");
        return result.sql;
    }

    // A column of the marks query, one per distinct SQL
    private named(names: Map<string, string>, sql: string, prefix: string): string {
        let name = names.get(sql);
        if (!name) {
            name = `${prefix}${names.size}`;
            names.set(sql, name);
            this.stage.stages.marks.select.push(`${sql} AS ${quoteId(name)}`);
        }
        return name;
    }

    // --- TOTAL() ---

    // TOTAL(aggregate): the aggregate over the underlying rows of the partition's marks
    // (calculations.md §3.2). The rows of the marks that survived step 7 are aggregated per
    // partition and LEFT JOINed onto the marks by the partition columns.
    private total(aggregateSql: string, partitionBy: string[]): TcExpr {
        const key = JSON.stringify([aggregateSql, partitionBy]);
        let column = this.totals.get(key);
        if (!column) {
            const stages = this.stage.stages;
            this.addTotalRows();
            const name = `tc_total_${this.totals.size}`;
            column = `$tct${this.totals.size}`;
            const keys = partitionBy.map((dimension) => quoteId(`$k_${dimension}`));
            const select = [...keys, `${aggregateSql} AS "v"`].join(', ');
            stages.final.ctes.push({
                name,
                sql: `SELECT ${select}\nFROM tc_rows${keys.length > 0 ? '\nGROUP BY ALL' : ''}`,
            });
            const on = partitionBy.map(
                (dimension) =>
                    `marks.${quoteId(dimension)} IS NOT DISTINCT FROM ${name}.${quoteId(`$k_${dimension}`)}`,
            );
            stages.final.joins.push(`LEFT JOIN ${name} ON ${on.join(' AND ') || 'TRUE'}`);
            stages.final.columns.push(`${name}."v" AS ${quoteId(column)}`);
            this.totals.set(key, column);
        }
        return { op: 'column', column };
    }

    // The rows behind the marks: every row after step 6, with its view dimensions, kept
    // when its mark is still there after the measure filters
    private addTotalRows() {
        if (this.hasTotalRows) return;
        this.hasTotalRows = true;
        const stages = this.stage.stages;
        const dimensions = this.stage.columns.filter((column) => column.role === 'dimension');
        const keys = dimensions.map((d) => `${d.sql} AS ${quoteId(`$k_${d.name}`)}`);
        const match = dimensions.map(
            (d) => `m.${quoteId(d.name)} IS NOT DISTINCT FROM r.${quoteId(`$k_${d.name}`)}`,
        );
        const rows = `SELECT ${['*', ...keys].join(', ')} FROM ${relationBefore(stages, 'viewLod')}`;
        const where = match.length > 0 ? ` WHERE ${match.join(' AND ')}` : '';
        stages.final.ctes.push({
            name: 'tc_rows',
            sql: `SELECT * FROM (${rows}) AS r\nWHERE EXISTS (SELECT 1 FROM marks AS m${where})`,
        });
    }
}

function usesPrevious(expr: TcExpr): boolean {
    if (expr.op === 'call') {
        return expr.fn === 'PREVIOUS_VALUE' || expr.args.some(usesPrevious);
    }
    switch (expr.op) {
        case 'unary':
            return usesPrevious(expr.operand);
        case 'binary':
            return usesPrevious(expr.left) || usesPrevious(expr.right);
        case 'in':
            return [expr.operand, ...expr.values].some(usesPrevious);
        case 'if':
            return (
                expr.branches.some((b) => usesPrevious(b.condition) || usesPrevious(b.then)) ||
                (expr.else !== undefined && usesPrevious(expr.else))
            );
        case 'case':
            return (
                usesPrevious(expr.subject) ||
                expr.whens.some((w) => usesPrevious(w.value) || usesPrevious(w.then)) ||
                (expr.else !== undefined && usesPrevious(expr.else))
            );
        default:
            return false;
    }
}

// Same lookup as the checker: exact name first, then case-insensitive
function fieldByName(fields: Field[], name: string): Field | undefined {
    const lower = name.toLowerCase();
    return (
        fields.find((field) => field.name === name) ??
        fields.find((field) => field.name.toLowerCase() === lower)
    );
}

// Every dimension of the view, outer to inner per shelf: Columns, Rows, Pages, then the
// Marks card. Measure Names isn't one: table calcs run per measure, before the unpivot.
export function viewDimensions(stage: Pick<TableCalcStage, 'columns' | 'layout'>): ViewDimension[] {
    const byName = new Map(
        stage.columns
            .filter((column) => column.role === 'dimension')
            .map((column) => [column.name, column]),
    );
    const dimensions = new Map<string, ViewDimension>();
    const add = (column: string, place: ViewDimension['place'], order: OrderKey[]) => {
        const query = byName.get(column);
        if (!query || dimensions.has(column)) return;
        const dimension: ViewDimension = { column, field: query.field, place, order };
        if (query.date) dimension.date = query.date;
        dimensions.set(column, dimension);
    };

    const { layout } = stage;
    for (const [place, shelf] of [
        ['columns', layout.columns],
        ['rows', layout.rows],
    ] as const) {
        for (const level of shelf.headers) add(level.column, place, levelOrder(level));
        for (const pill of shelf.axes.flatMap((slot) => slot.pills)) {
            add(pill.column, place, [{ column: pill.column, direction: 'asc' }]);
        }
    }
    for (const level of layout.pages) add(level.column, 'pages', levelOrder(level));
    for (const name of byName.keys()) add(name, 'marks', [{ column: name, direction: 'asc' }]);
    return [...dimensions.values()];
}

// A header's values in the order the view shows them: fixed members or a manual sort
// first, then a sort by field (its value per mark, compiler/filters), then the values
function levelOrder(level: HeaderLevel): OrderKey[] {
    const listed = level.members ?? level.order;
    if (listed) return [{ column: level.column, direction: 'asc', members: listed }];
    const value: OrderKey = { column: level.column, direction: level.direction };
    if (!level.sortColumn) return [value];
    return [
        { column: level.sortColumn, direction: level.direction },
        { ...value, direction: 'asc' },
    ];
}
