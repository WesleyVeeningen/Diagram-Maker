// A checked calc AST → one DuckDB SQL expression (architecture.md §4.3, §7.2).
// Row-level calcs become an expression per source row, aggregate calcs an expression over
// the rows of a mark. Where the expression goes in the query is the compiler's business.
//
// Semantics we spell out instead of trusting DuckDB defaults (calculations.md §1.3):
// - x / 0 is NULL: the divisor goes through NULLIF(divisor, 0)
// - integer / integer is a float (DuckDB's / already is); DIV() is the integer division
// - integer + - * widen to BIGINT first, so two INTEGER columns can't overflow 32 bits
// - arithmetic and comparisons with a NULL operand are NULL; AND / OR are three-valued
// - IF and CASE fall through to ELSE on a NULL condition (SQL CASE already does)
// - date + number adds days, date - date counts days
import type { CalcField, Field, Parameter } from '../../spec/index.ts';
import type { BinaryExpr, CallExpr, Diagnostic, Expr, FieldRef, Span } from '../ast.ts';
import { check, type CalcType, type CheckEnv, type Checked, type Level } from '../checker.ts';
import { findFunction, type ParamType } from '../functions.ts';
import { lodToken } from '../lod/token.ts';
import { parse } from '../parser.ts';
import { addDaysSql, type DateType, type WeekStart } from './dates.ts';
import { callSql, CalcSpanError, type SqlArg } from './functions.ts';
import {
    CalcSqlError,
    dateLiteral,
    numberLiteral,
    quoteId,
    scalarLiteral,
    stringLiteral,
} from './quote.ts';

// What a calc can read. Every field is read through readField, except calculated fields,
// whose formulas are compiled and inlined here.
export interface SqlScope {
    fields: Field[];
    parameters: Parameter[];
    weekStart: WeekStart;
    // When set, [Name].[Field] must use this data source name as qualifier
    dataSourceName?: string;
    // SQL for one row's value of a field that isn't a calc. Defaults to readColumn.
    readField?: (field: Exclude<Field, CalcField>) => { sql: string } | { error: string };
    // Level of detail expressions (src/calc/lod, #24) take over nodes through this. It sees
    // every node first; undefined means "compile it the usual way".
    translate?: (expr: Expr, translator: NodeTranslator) => string | undefined;
}

// What translate() gets: the checked formula the node belongs to (an inlined calc has its
// own), and a way to compile other nodes of it with the same scope
export interface NodeTranslator {
    readonly checked: Checked;
    readonly scope: SqlScope;
    visit(expr: Expr): string;
}

export type SqlResult =
    | { ok: true; sql: string; dataType: CalcType; level: Level }
    | { ok: false; diagnostics: Diagnostic[] };

// The calc SQL can't grow without bound: nested calcs are inlined, and some functions repeat
// their arguments, so a formula built to blow up is stopped here
export const MAX_SQL_LENGTH = 200_000;

// Column fields, read by id from the data source view src/data builds (dsv_<id>)
export function readColumn(field: Exclude<Field, CalcField>): { sql: string } | { error: string } {
    if (field.source === 'column') return { sql: quoteId(field.id) };
    return { error: `[${field.name}] can't be used in a calculation yet.` };
}

export function checkEnv(scope: SqlScope, fieldId?: string): CheckEnv {
    return {
        fields: scope.fields,
        parameters: scope.parameters,
        dataSourceName: scope.dataSourceName,
        fieldId,
    };
}

// Parse, check and compile a formula in one go
export function formulaToSql(source: string, scope: SqlScope, fieldId?: string): SqlResult {
    const parsed = parse(source);
    if (!parsed.ast) return { ok: false, diagnostics: parsed.diagnostics };
    return toSql(check(parsed.ast, checkEnv(scope, fieldId)), scope);
}

// A calculated field's formula as SQL
export function calcFieldToSql(field: CalcField, scope: SqlScope): SqlResult {
    return formulaToSql(field.formula, scope, field.id);
}

export function toSql(checked: Checked, scope: SqlScope): SqlResult {
    const errors = checked.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    if (errors.length > 0) return { ok: false, diagnostics: checked.diagnostics };
    return new Translator(checked, scope, new Map(), []).run();
}

// One node of a checked formula, like the body of an LOD, compiled on its own
export function exprToSql(checked: Checked, expr: Expr, scope: SqlScope): SqlResult {
    return new Translator(checked, scope, new Map(), []).run(expr);
}

// A calculated field compiled while compiling another, so every use inlines the same SQL
type CalcCache = Map<string, { sql: string } | { error: string }>;

class Translator implements NodeTranslator {
    readonly checked: Checked;
    readonly scope: SqlScope;
    private cache: CalcCache;
    // Calcs being compiled right now, outermost first, to stop a cycle the checker missed
    private stack: string[];

    constructor(checked: Checked, scope: SqlScope, cache: CalcCache, stack: string[]) {
        this.checked = checked;
        this.scope = scope;
        this.cache = cache;
        this.stack = stack;
    }

    run(root: Expr = this.checked.ast): SqlResult {
        try {
            const sql = this.visit(root);
            if (sql.length > MAX_SQL_LENGTH) {
                throw new CalcSpanError('This calculation is too complex.', root);
            }
            const info = this.checked.info.get(root);
            const dataType = info?.dataType ?? this.checked.dataType;
            return { ok: true, sql, dataType, level: info?.level ?? this.checked.level };
        } catch (error) {
            if (!(error instanceof CalcSqlError)) throw error;
            const span = error instanceof CalcSpanError ? error.span : root;
            const diagnostic: Diagnostic = {
                severity: 'error',
                message: error.message,
                from: span.from,
                to: span.to,
            };
            return { ok: false, diagnostics: [diagnostic] };
        }
    }

    private typeOf(expr: Expr): CalcType {
        return this.checked.info.get(expr)?.dataType ?? 'unknown';
    }

    private levelOf(expr: Expr): Level {
        return this.checked.info.get(expr)?.level ?? 'constant';
    }

    // Quoting failures (a NUL in a string, an infinite number) point at the literal
    private at<T>(span: Span, build: () => T): T {
        try {
            return build();
        } catch (error) {
            if (error instanceof CalcSqlError && !(error instanceof CalcSpanError)) {
                throw new CalcSpanError(error.message, span);
            }
            throw error;
        }
    }

    visit(expr: Expr): string {
        const custom = this.scope.translate?.(expr, this);
        if (custom !== undefined) return custom;
        switch (expr.kind) {
            case 'number':
                return this.at(expr, () => numberLiteral(expr.value, expr.isInteger));
            case 'string':
                return this.at(expr, () => stringLiteral(expr.value));
            case 'boolean':
                return expr.value ? 'TRUE' : 'FALSE';
            case 'null':
                return 'NULL';
            case 'date':
                return this.at(expr, () => dateLiteral(expr.value, expr.hasTime));
            case 'field':
                return this.visitField(expr);
            case 'parameter': {
                const lower = expr.name.toLowerCase();
                const parameter =
                    this.scope.parameters.find((candidate) => candidate.name === expr.name) ??
                    this.scope.parameters.find((p) => p.name.toLowerCase() === lower);
                if (!parameter) {
                    throw new CalcSpanError(`Unknown parameter [Parameters].[${expr.name}].`, expr);
                }
                return this.at(expr, () => scalarLiteral(parameter.value, parameter.dataType));
            }
            case 'unary': {
                const operand = this.visit(expr.operand);
                return expr.op === '-' ? `(-${operand})` : `(NOT ${operand})`;
            }
            case 'binary':
                return this.visitBinary(expr);
            case 'in': {
                const values = expr.values.map((value) => this.visit(value)).join(', ');
                const op = expr.negated ? 'NOT IN' : 'IN';
                return `(${this.visit(expr.operand)} ${op} (${values}))`;
            }
            case 'call':
                return this.visitCall(expr);
            case 'if': {
                const whens = expr.branches
                    .map((b) => `WHEN ${this.visit(b.condition)} THEN ${this.visit(b.then)}`)
                    .join(' ');
                const otherwise = expr.else ? ` ELSE ${this.visit(expr.else)}` : '';
                return `CASE ${whens}${otherwise} END`;
            }
            case 'case': {
                const whens = expr.whens
                    .map((w) => `WHEN ${this.visit(w.value)} THEN ${this.visit(w.then)}`)
                    .join(' ');
                const otherwise = expr.else ? ` ELSE ${this.visit(expr.else)}` : '';
                return `CASE ${this.visit(expr.subject)} ${whens}${otherwise} END`;
            }
            case 'lod':
                // A column the compiler joins in later (src/calc/lod)
                return lodToken(expr, this);
        }
    }

    // --- Fields ---

    private visitField(expr: FieldRef): string {
        // Same lookup as the checker: exact name first, then case-insensitive
        const lower = expr.name.toLowerCase();
        const field =
            this.scope.fields.find((candidate) => candidate.name === expr.name) ??
            this.scope.fields.find((candidate) => candidate.name.toLowerCase() === lower);
        if (!field) throw new CalcSpanError(`Unknown field [${expr.name}].`, expr);

        if (field.source !== 'calc') {
            const read = (this.scope.readField ?? readColumn)(field);
            if ('error' in read) throw new CalcSpanError(read.error, expr);
            return read.sql;
        }

        const compiled = this.inlineCalc(field);
        if ('error' in compiled) throw new CalcSpanError(compiled.error, expr);
        return `(${compiled.sql})`;
    }

    // A calc inside a calc is inlined. Its errors are shown on the reference.
    private inlineCalc(field: CalcField): { sql: string } | { error: string } {
        const cached = this.cache.get(field.id);
        if (cached) return cached;
        if (this.stack.includes(field.id)) {
            return { error: `Circular reference: [${field.name}] depends on itself.` };
        }

        let result: { sql: string } | { error: string };
        const parsed = parse(field.formula);
        if (!parsed.ast) {
            result = { error: `[${field.name}] has errors in its formula.` };
        } else {
            const checked = check(parsed.ast, checkEnv(this.scope, field.id));
            if (checked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
                result = { error: `[${field.name}] has errors in its formula.` };
            } else {
                const nested = new Translator(checked, this.scope, this.cache, [
                    ...this.stack,
                    field.id,
                ]).run();
                result = nested.ok
                    ? { sql: nested.sql }
                    : { error: `[${field.name}]: ${nested.diagnostics[0].message}` };
            }
        }
        this.cache.set(field.id, result);
        return result;
    }

    // --- Operators ---

    private visitBinary(expr: BinaryExpr): string {
        const left = this.visit(expr.left);
        const right = this.visit(expr.right);
        // A side that is always NULL takes the type of the other side
        const l =
            this.typeOf(expr.left) === 'null' ? this.typeOf(expr.right) : this.typeOf(expr.left);
        const r = this.typeOf(expr.right) === 'null' ? l : this.typeOf(expr.right);

        switch (expr.op) {
            case 'AND':
            case 'OR':
                return `(${left} ${expr.op} ${right})`;
            case '=':
            case '<>':
            case '<':
            case '<=':
            case '>':
            case '>=':
                return `(${left} ${expr.op} ${right})`;
        }

        // Arithmetic with NULL is NULL, whatever the other side is
        if (expr.left.kind === 'null' || expr.right.kind === 'null') return 'NULL';
        const isDate = (type: CalcType): type is DateType => type === 'date' || type === 'datetime';
        const isInteger = this.typeOf(expr) === 'integer';
        const level = this.levelOf(expr);

        switch (expr.op) {
            case '+':
                if (l === 'string') return `(${left} || ${right})`;
                if (isDate(l)) return addDaysSql(left, right, l, r === 'integer', level);
                if (isDate(r)) return addDaysSql(right, left, r, l === 'integer', level);
                return isInteger ? `(CAST(${left} AS BIGINT) + ${right})` : `(${left} + ${right})`;
            case '-':
                if (isDate(l) && isDate(r)) {
                    // Whole days between two dates, fractional days with times
                    if (l === 'date' && r === 'date') return `date_diff('day', ${right}, ${left})`;
                    return `((epoch(CAST(${left} AS TIMESTAMP)) - epoch(CAST(${right} AS TIMESTAMP))) / 86400)`;
                }
                if (isDate(l)) return addDaysSql(left, `(-${right})`, l, r === 'integer', level);
                return isInteger ? `(CAST(${left} AS BIGINT) - ${right})` : `(${left} - ${right})`;
            case '*':
                return isInteger ? `(CAST(${left} AS BIGINT) * ${right})` : `(${left} * ${right})`;
            case '/':
                return `(${left} / NULLIF(${right}, 0))`;
            case '%':
                return `(${left} % NULLIF(${right}, 0))`;
            case '^':
                return `nullif(power(${left}, ${right}), CAST('NaN' AS DOUBLE))`;
        }
    }

    // --- Functions ---

    private visitCall(expr: CallExpr): string {
        const def = findFunction(expr.name);
        if (def?.category === 'tableCalc') {
            // Table calcs run on the marks after the query (architecture.md §7.4). The
            // compiler routes them to src/calc/table-calcs, which only sends the aggregate
            // parts of a formula here.
            throw new CalcSpanError(
                `${def.name} is a table calculation: it runs on the marks, not in SQL.`,
                expr.nameSpan,
            );
        }
        const signature = def?.signatures.find((candidate) => {
            const required = candidate.params.filter((param) => !param.optional).length;
            return expr.args.length >= required && expr.args.length <= candidate.params.length;
        });

        const args: SqlArg[] = expr.args.map((node, i) => {
            const type = this.typeOf(node);
            // A bare NULL argument gets a type, so DuckDB can pick the function overload
            const sql =
                type === 'null' && node.kind === 'null'
                    ? `CAST(NULL AS ${nullType(signature?.params[i]?.type, this.typeOf(expr))})`
                    : this.visit(node);
            return { sql, type, level: this.levelOf(node), node };
        });

        return callSql({
            node: expr,
            args,
            returns: this.typeOf(expr),
            level: this.levelOf(expr),
            weekStart: this.scope.weekStart,
        });
    }
}

// The SQL type for a NULL passed where a parameter of this type is expected
function nullType(param: ParamType | undefined, returns: CalcType): string {
    switch (param) {
        case 'number':
        case 'N':
            return 'DOUBLE';
        case 'boolean':
            return 'BOOLEAN';
        case 'date':
        case 'D':
            return 'DATE';
        case 'T':
            if (returns === 'integer') return 'BIGINT';
            if (returns === 'float') return 'DOUBLE';
            if (returns === 'boolean') return 'BOOLEAN';
            if (returns === 'date') return 'DATE';
            if (returns === 'datetime') return 'TIMESTAMP';
            return 'VARCHAR';
        default:
            return 'VARCHAR';
    }
}
