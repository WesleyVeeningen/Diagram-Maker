// Type and level checker. Every AST node gets a data type and an aggregation level
// (docs/recon/calculations.md §2.1, docs/architecture.md §7.1), and mixing errors are reported
// with the span of the part that is wrong.
import type { CalcField, DataType, Field, FieldId, Id, Parameter } from '../spec/index.ts';
import type {
    BinaryExpr,
    CallExpr,
    CaseExpr,
    Diagnostic,
    Expr,
    FieldRef,
    IfExpr,
    InExpr,
    LodExpr,
    ParameterRef,
    Span,
    UnaryExpr,
} from './ast.ts';
import { DATE_PARTS, findFunction, SORT_ORDERS, type FunctionDef } from './functions.ts';
import { parse } from './parser.ts';

// - constant: literals, parameters and functions of only constants
// - row: per source row (fields, row functions, FIXED results)
// - aggregate: one value per mark (SUM, AVG, ...)
// - viewLod: INCLUDE / EXCLUDE results, row-shaped but tied to the view's dimensions
// - tableCalc: computed on the marks after the query; mixes like an aggregate
export type Level = 'constant' | 'row' | 'aggregate' | 'viewLod' | 'tableCalc';

// 'null' is the type of NULL itself. 'unknown' only shows up next to an error.
export type CalcType = DataType | 'null' | 'unknown';

export interface NodeInfo {
    dataType: CalcType;
    level: Level;
}

export interface CheckEnv {
    // Fields of the calc's data source. Calculated fields are checked recursively.
    fields: Field[];
    parameters: Parameter[];
    // When set, [Name].[Field] must use this data source name as qualifier
    dataSourceName?: string;
    // The calculated field being edited, so a formula that refers to itself is caught
    fieldId?: Id;
}

export interface Checked {
    ast: Expr;
    dataType: CalcType;
    level: Level;
    // Fields and parameters the formula reads directly, in order of first use
    refs: FieldId[];
    parameters: Id[];
    diagnostics: Diagnostic[];
    // Type and level of every node, for the SQL compiler (#22) and editor hovers
    info: Map<Expr, NodeInfo>;
}

// Checking state of a calculated field referenced by the formula
type FieldState = NodeInfo | 'checking' | 'error' | 'cycle';

// Higher wins when levels combine
const LEVEL_RANK: Record<Level, number> = {
    constant: 0,
    row: 1,
    viewLod: 2,
    aggregate: 3,
    tableCalc: 4,
};

const UNKNOWN: NodeInfo = { dataType: 'unknown', level: 'constant' };

function isRowLike(level: Level) {
    return level === 'row' || level === 'viewLod';
}

function isAggregateLike(level: Level) {
    return level === 'aggregate' || level === 'tableCalc';
}

function isNumeric(type: CalcType) {
    return type === 'integer' || type === 'float';
}

function isDateLike(type: CalcType) {
    return type === 'date' || type === 'datetime';
}

// The common type of two values, or undefined when they don't go together.
// NULL fits anything, integer widens to float and date to datetime.
export function unifyTypes(a: CalcType, b: CalcType): CalcType | undefined {
    if (a === 'unknown' || b === 'unknown') return 'unknown';
    if (a === b) return a;
    if (a === 'null') return b;
    if (b === 'null') return a;
    if (isNumeric(a) && isNumeric(b)) return 'float';
    if (isDateLike(a) && isDateLike(b)) return 'datetime';
    return undefined;
}

// Result type of an arithmetic operator, or undefined when it can't be applied
function arithmeticType(op: string, left: CalcType, right: CalcType): CalcType | undefined {
    if (left === 'null' && right === 'null') return 'null';
    // A NULL operand takes the type of the other side
    const l = left === 'null' ? right : left;
    const r = right === 'null' ? left : right;

    if (isNumeric(l) && isNumeric(r)) {
        if (op === '/' || op === '^') return 'float';
        return l === 'integer' && r === 'integer' ? 'integer' : 'float';
    }
    if (op === '+') {
        if (l === 'string' && r === 'string') return 'string';
        if (isDateLike(l) && isNumeric(r)) return l;
        if (isNumeric(l) && isDateLike(r)) return r;
    }
    if (op === '-') {
        if (isDateLike(l) && isNumeric(r)) return l;
        // Days between two dates. Whole days for dates, fractional with times.
        if (isDateLike(l) && isDateLike(r)) {
            return l === 'date' && r === 'date' ? 'integer' : 'float';
        }
    }
    return undefined;
}

// "2 arguments", "1 or 2 arguments", "1 to 3 arguments"
function describeCounts(counts: number[]): string {
    const sorted = [...new Set(counts)].sort((a, b) => a - b);
    const last = sorted[sorted.length - 1];
    const noun = last === 1 ? 'argument' : 'arguments';
    if (sorted.length === 1) return last === 0 ? 'no arguments' : `${last} ${noun}`;
    const isRange = sorted.every((count, i) => i === 0 || count === sorted[i - 1] + 1);
    if (isRange && sorted.length > 2) return `${sorted[0]} to ${last} ${noun}`;
    return `${sorted.slice(0, -1).join(', ')} or ${last} ${noun}`;
}

const TYPE_NAMES: Record<string, string> = {
    number: 'a number',
    string: 'a string',
    boolean: 'a boolean',
    date: 'a date',
};

export function check(ast: Expr, env: CheckEnv): Checked {
    const cache = new Map<Id, FieldState>();
    if (env.fieldId) cache.set(env.fieldId, 'checking');
    return new Checker(env, cache).run(ast);
}

// Parse and check in one go, which is what the calc editor needs on every keystroke
export function checkFormula(source: string, env: CheckEnv): Omit<Checked, 'ast'> & { ast?: Expr } {
    const parsed = parse(source);
    if (!parsed.ast) {
        return {
            dataType: 'unknown',
            level: 'constant',
            refs: [],
            parameters: [],
            diagnostics: parsed.diagnostics,
            info: new Map(),
        };
    }
    return check(parsed.ast, env);
}

class Checker {
    private env: CheckEnv;
    private cache: Map<Id, FieldState>;
    private diagnostics: Diagnostic[] = [];
    private info = new Map<Expr, NodeInfo>();
    private refs = new Set<FieldId>();
    private parameters = new Set<Id>();
    // Set when a referenced calc turned out to depend on itself
    foundCycle = false;

    constructor(env: CheckEnv, cache: Map<Id, FieldState>) {
        this.env = env;
        this.cache = cache;
    }

    run(ast: Expr): Checked {
        const root = this.visit(ast);
        return {
            ast,
            dataType: root.dataType,
            level: root.level,
            refs: [...this.refs],
            parameters: [...this.parameters],
            diagnostics: this.diagnostics,
            info: this.info,
        };
    }

    private error(message: string, span: Span) {
        this.diagnostics.push({ severity: 'error', message, from: span.from, to: span.to });
    }

    private visit(expr: Expr): NodeInfo {
        const result = this.visitNode(expr);
        this.info.set(expr, result);
        return result;
    }

    private visitNode(expr: Expr): NodeInfo {
        switch (expr.kind) {
            case 'number':
                return { dataType: expr.isInteger ? 'integer' : 'float', level: 'constant' };
            case 'string':
                return { dataType: 'string', level: 'constant' };
            case 'boolean':
                return { dataType: 'boolean', level: 'constant' };
            case 'null':
                return { dataType: 'null', level: 'constant' };
            case 'date':
                return { dataType: expr.hasTime ? 'datetime' : 'date', level: 'constant' };
            case 'field':
                return this.visitField(expr);
            case 'parameter':
                return this.visitParameter(expr);
            case 'unary':
                return this.visitUnary(expr);
            case 'binary':
                return this.visitBinary(expr);
            case 'in':
                return this.visitIn(expr);
            case 'call':
                return this.visitCall(expr);
            case 'if':
                return this.visitIf(expr);
            case 'case':
                return this.visitCase(expr);
            case 'lod':
                return this.visitLod(expr);
        }
    }

    // Combines the levels of the parts of one operator, function, IF or CASE.
    // Row-level next to aggregate is the classic error; the row-level part gets the underline.
    private mixLevels(parts: { info: NodeInfo; span: Span }[], where: string): Level {
        const rowPart = parts.find((part) => isRowLike(part.info.level));
        const aggregatePart = parts.find((part) => isAggregateLike(part.info.level));
        if (rowPart && aggregatePart) {
            this.error(`Cannot mix aggregate and non-aggregate values in ${where}.`, rowPart.span);
        }
        let level: Level = 'constant';
        for (const part of parts) {
            if (LEVEL_RANK[part.info.level] > LEVEL_RANK[level]) level = part.info.level;
        }
        return level;
    }

    // --- References ---

    private visitField(expr: FieldRef): NodeInfo {
        const { dataSourceName } = this.env;
        if (
            expr.qualifier !== undefined &&
            dataSourceName !== undefined &&
            expr.qualifier.toLowerCase() !== dataSourceName.toLowerCase()
        ) {
            this.error(`Unknown data source [${expr.qualifier}].`, expr);
            return UNKNOWN;
        }

        // Exact name first, then case-insensitive
        const lower = expr.name.toLowerCase();
        const field =
            this.env.fields.find((candidate) => candidate.name === expr.name) ??
            this.env.fields.find((candidate) => candidate.name.toLowerCase() === lower);
        if (!field) {
            this.error(`Unknown field [${expr.name}].`, expr);
            return UNKNOWN;
        }

        this.refs.add(field.id);
        if (field.source === 'calc') return this.calcFieldInfo(field, expr);
        return { dataType: field.dataType, level: 'row' };
    }

    // A calculated field has the type and level of its own formula
    private calcFieldInfo(field: CalcField, span: Span): NodeInfo {
        const state = this.cache.get(field.id);

        if (state === 'checking' || state === 'cycle') {
            this.foundCycle = true;
            this.error(`Circular reference: [${field.name}] depends on itself.`, span);
            return UNKNOWN;
        }
        if (state === 'error') {
            this.error(`[${field.name}] has errors in its formula.`, span);
            return UNKNOWN;
        }
        if (state) return state;

        this.cache.set(field.id, 'checking');
        const parsed = parse(field.formula);
        let nested: Checker | undefined;
        let ok = false;
        let result = UNKNOWN;
        if (parsed.ast) {
            nested = new Checker(this.env, this.cache);
            const checked = nested.run(parsed.ast);
            ok = checked.diagnostics.length === 0;
            const dataType =
                checked.dataType === 'unknown' || checked.dataType === 'null'
                    ? field.dataType
                    : checked.dataType;
            result = { dataType, level: checked.level };
        }

        if (ok) {
            this.cache.set(field.id, result);
            return result;
        }
        if (nested?.foundCycle) {
            this.cache.set(field.id, 'cycle');
            this.foundCycle = true;
            this.error(`Circular reference: [${field.name}] depends on itself.`, span);
        } else {
            this.cache.set(field.id, 'error');
            this.error(`[${field.name}] has errors in its formula.`, span);
        }
        return UNKNOWN;
    }

    private visitParameter(expr: ParameterRef): NodeInfo {
        const lower = expr.name.toLowerCase();
        const parameter =
            this.env.parameters.find((candidate) => candidate.name === expr.name) ??
            this.env.parameters.find((candidate) => candidate.name.toLowerCase() === lower);
        if (!parameter) {
            this.error(`Unknown parameter [Parameters].[${expr.name}].`, expr);
            return UNKNOWN;
        }
        this.parameters.add(parameter.id);
        return { dataType: parameter.dataType, level: 'constant' };
    }

    // --- Operators ---

    private visitUnary(expr: UnaryExpr): NodeInfo {
        const operand = this.visit(expr.operand);
        const type = operand.dataType;
        if (type === 'unknown' || type === 'null') return operand;

        if (expr.op === '-') {
            if (isNumeric(type)) return operand;
            this.error(`Can't negate a ${type} value.`, expr);
            return { dataType: 'unknown', level: operand.level };
        }

        if (type !== 'boolean') {
            this.error(`NOT needs a boolean value, found ${type}.`, expr.operand);
            return { dataType: 'unknown', level: operand.level };
        }
        return operand;
    }

    private visitBinary(expr: BinaryExpr): NodeInfo {
        const left = this.visit(expr.left);
        const right = this.visit(expr.right);
        const where = expr.op === 'AND' || expr.op === 'OR' ? expr.op : `'${expr.op}'`;
        const level = this.mixLevels(
            [
                { info: left, span: expr.left },
                { info: right, span: expr.right },
            ],
            where,
        );
        const l = left.dataType;
        const r = right.dataType;
        if (l === 'unknown' || r === 'unknown') return { dataType: 'unknown', level };

        switch (expr.op) {
            case 'AND':
            case 'OR': {
                let ok = true;
                for (const [side, type] of [
                    [expr.left, l],
                    [expr.right, r],
                ] as const) {
                    if (type !== 'boolean' && type !== 'null') {
                        this.error(`${expr.op} needs boolean values, found ${type}.`, side);
                        ok = false;
                    }
                }
                return { dataType: ok ? 'boolean' : 'unknown', level };
            }
            case '=':
            case '<>':
            case '<':
            case '<=':
            case '>':
            case '>=':
                if (unifyTypes(l, r) === undefined) {
                    this.error(`Can't compare ${l} and ${r} values.`, expr);
                    return { dataType: 'unknown', level };
                }
                return { dataType: 'boolean', level };
            default: {
                const type = arithmeticType(expr.op, l, r);
                if (type === undefined) {
                    this.error(`Can't use '${expr.op}' with ${l} and ${r} values.`, expr);
                    return { dataType: 'unknown', level };
                }
                return { dataType: type, level };
            }
        }
    }

    private visitIn(expr: InExpr): NodeInfo {
        const operand = this.visit(expr.operand);
        const values = expr.values.map((value) => this.visit(value));
        const level = this.mixLevels(
            [
                { info: operand, span: expr.operand },
                ...values.map((info, i) => ({ info, span: expr.values[i] })),
            ],
            'IN',
        );

        let ok = true;
        values.forEach((value, i) => {
            if (unifyTypes(operand.dataType, value.dataType) === undefined) {
                this.error(
                    `Can't compare ${operand.dataType} and ${value.dataType} values.`,
                    expr.values[i],
                );
                ok = false;
            }
        });
        return { dataType: ok ? 'boolean' : 'unknown', level };
    }

    // --- Functions ---

    private visitCall(expr: CallExpr): NodeInfo {
        const args = expr.args.map((arg) => this.visit(arg));
        const def = findFunction(expr.name);
        if (!def) {
            this.error(`Unknown function ${expr.name}.`, expr.nameSpan);
            return UNKNOWN;
        }

        const signature = def.signatures.find((candidate) => {
            const required = candidate.params.filter((param) => !param.optional).length;
            return args.length >= required && args.length <= candidate.params.length;
        });
        if (!signature) {
            const counts = def.signatures.flatMap((candidate) => {
                const required = candidate.params.filter((param) => !param.optional).length;
                const options: number[] = [];
                for (let count = required; count <= candidate.params.length; count++) {
                    options.push(count);
                }
                return options;
            });
            this.error(
                `${def.name} expects ${describeCounts(counts)}, found ${args.length}.`,
                expr,
            );
            return UNKNOWN;
        }

        const dataType = this.callType(expr, def, signature.params, signature.returns, args);
        const level = this.callLevel(expr, def, signature.level, args);
        return { dataType, level };
    }

    // Checks the argument types against the signature and works out the return type
    private callType(
        expr: CallExpr,
        def: FunctionDef,
        params: FunctionDef['signatures'][number]['params'],
        returns: FunctionDef['signatures'][number]['returns'],
        args: NodeInfo[],
    ): CalcType {
        // What the T, N and D type variables settled on
        const bound: Record<'T' | 'N' | 'D', CalcType> = { T: 'null', N: 'null', D: 'null' };
        let failed = false;

        args.forEach((arg, i) => {
            const param = params[i];
            const node = expr.args[i];
            const type = arg.dataType;
            if (type === 'unknown') {
                failed = true;
                return;
            }

            const mismatch = (expected: string) => {
                this.error(
                    `Argument ${i + 1} of ${def.name} must be ${expected}, found ${type}.`,
                    node,
                );
                failed = true;
            };

            switch (param.type) {
                case 'any':
                    break;
                case 'number':
                case 'N':
                    if (type !== 'null' && !isNumeric(type)) mismatch(TYPE_NAMES.number);
                    else if (param.type === 'N') bound.N = unifyTypes(bound.N, type) ?? 'float';
                    break;
                case 'date':
                case 'D':
                    if (type !== 'null' && !isDateLike(type)) mismatch(TYPE_NAMES.date);
                    else if (param.type === 'D') bound.D = unifyTypes(bound.D, type) ?? 'datetime';
                    break;
                case 'boolean':
                    if (type !== 'null' && type !== 'boolean') mismatch(TYPE_NAMES.boolean);
                    break;
                case 'string':
                    if (type !== 'null' && type !== 'string') mismatch(TYPE_NAMES.string);
                    break;
                case 'datepart':
                case 'order':
                    if (type !== 'null' && type !== 'string') mismatch(TYPE_NAMES.string);
                    else this.checkWord(param.type, node);
                    break;
                case 'T': {
                    const unified = unifyTypes(bound.T, type);
                    if (unified === undefined) {
                        this.error(
                            `Arguments of ${def.name} must have the same type, found ${bound.T} and ${type}.`,
                            node,
                        );
                        failed = true;
                    } else {
                        bound.T = unified;
                    }
                    break;
                }
            }
        });

        if (failed) return 'unknown';
        if (returns === 'T' || returns === 'N' || returns === 'D') return bound[returns];
        return returns;
    }

    // A date part or sort order written as a literal must be a word we know
    private checkWord(kind: 'datepart' | 'order', node: Expr) {
        if (node.kind !== 'string') return;
        const word = node.value.toLowerCase();
        if (kind === 'datepart' && !DATE_PARTS.includes(word)) {
            this.error(
                `Unknown date part '${node.value}'. Use one of: ${DATE_PARTS.join(', ')}.`,
                node,
            );
        }
        if (kind === 'order' && !SORT_ORDERS.includes(word)) {
            this.error(`Unknown sort order '${node.value}'. Use 'asc' or 'desc'.`, node);
        }
    }

    private callLevel(
        expr: CallExpr,
        def: FunctionDef,
        level: FunctionDef['signatures'][number]['level'],
        args: NodeInfo[],
    ): Level {
        if (level === 'row') {
            return this.mixLevels(
                args.map((info, i) => ({ info, span: expr.args[i] })),
                def.name,
            );
        }

        if (level === 'aggregate') {
            const index = args.findIndex((arg) => isAggregateLike(arg.level));
            if (index !== -1) {
                this.error(
                    `Argument to ${def.name} is already an aggregation and can't be aggregated again.`,
                    expr.args[index],
                );
            }
            return 'aggregate';
        }

        // Table calcs run on aggregated marks, so row-level input has no meaning
        const index = args.findIndex((arg) => isRowLike(arg.level));
        if (index !== -1) {
            this.error(
                `${def.name} is a table calculation, so its arguments must be aggregated, like SUM([Sales]).`,
                expr.args[index],
            );
        }
        return 'tableCalc';
    }

    // --- IF and CASE ---

    private visitIf(expr: IfExpr): NodeInfo {
        const parts: { info: NodeInfo; span: Span }[] = [];
        const results: { info: NodeInfo; span: Span }[] = [];

        expr.branches.forEach((branch, i) => {
            const condition = this.visit(branch.condition);
            const type = condition.dataType;
            if (type !== 'boolean' && type !== 'null' && type !== 'unknown') {
                const keyword = i === 0 ? 'IF' : 'ELSEIF';
                this.error(
                    `The ${keyword} condition must be a boolean, found ${type}.`,
                    branch.condition,
                );
            }
            parts.push({ info: condition, span: branch.condition });
            results.push({ info: this.visit(branch.then), span: branch.then });
        });
        if (expr.else) results.push({ info: this.visit(expr.else), span: expr.else });

        const level = this.mixLevels([...parts, ...results], 'IF');
        return { dataType: this.resultType(results, 'IF'), level };
    }

    private visitCase(expr: CaseExpr): NodeInfo {
        const subject = this.visit(expr.subject);
        const parts: { info: NodeInfo; span: Span }[] = [{ info: subject, span: expr.subject }];
        const results: { info: NodeInfo; span: Span }[] = [];

        for (const when of expr.whens) {
            const value = this.visit(when.value);
            if (unifyTypes(subject.dataType, value.dataType) === undefined) {
                this.error(
                    `Can't compare ${subject.dataType} and ${value.dataType} values in CASE.`,
                    when.value,
                );
            }
            parts.push({ info: value, span: when.value });
            results.push({ info: this.visit(when.then), span: when.then });
        }
        if (expr.else) results.push({ info: this.visit(expr.else), span: expr.else });

        const level = this.mixLevels([...parts, ...results], 'CASE');
        return { dataType: this.resultType(results, 'CASE'), level };
    }

    // All branches of IF or CASE must return the same type
    private resultType(results: { info: NodeInfo; span: Span }[], where: string): CalcType {
        let type: CalcType = 'null';
        for (const result of results) {
            const unified = unifyTypes(type, result.info.dataType);
            if (unified === undefined) {
                this.error(
                    `All results of ${where} must have the same type, found ${type} and ${result.info.dataType}.`,
                    result.span,
                );
                return 'unknown';
            }
            type = unified;
        }
        return type;
    }

    // --- Level of detail ---

    private visitLod(expr: LodExpr): NodeInfo {
        for (const dim of expr.dims) {
            const info = this.visit(dim);
            if (info.level === 'tableCalc') {
                this.error(
                    "Table calculations can't be used inside a level of detail expression.",
                    dim,
                );
            } else if (info.level !== 'row' && info.level !== 'constant') {
                this.error(
                    'Dimensions of a level of detail expression must be row-level, not aggregated.',
                    dim,
                );
            }
        }

        const body = this.visit(expr.body);
        if (body.level === 'tableCalc') {
            this.error(
                "Table calculations can't be used inside a level of detail expression.",
                expr.body,
            );
        } else if (body.level !== 'aggregate') {
            this.error(
                'The body of a level of detail expression must be an aggregation, like SUM([Sales]).',
                expr.body,
            );
        }

        // FIXED results are row-level columns; INCLUDE and EXCLUDE depend on the view
        return { dataType: body.dataType, level: expr.type === 'fixed' ? 'row' : 'viewLod' };
    }
}
