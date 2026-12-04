// The calc language AST. Every node carries its source span so the editor can underline it
// and later stages (#22 SQL, #24 LOD) can point errors back at the formula.

// Half-open character range in the formula text: source.slice(from, to)
export interface Span {
    from: number;
    to: number;
}

// Problems found while lexing, parsing or checking a formula
export interface Diagnostic {
    severity: 'error' | 'warning';
    message: string;
    from: number;
    to: number;
}

export type ArithmeticOp = '+' | '-' | '*' | '/' | '%' | '^';
// '==' is stored as '=' and '!=' as '<>'
export type ComparisonOp = '=' | '<>' | '<' | '<=' | '>' | '>=';
export type LogicalOp = 'AND' | 'OR';
export type BinaryOp = ArithmeticOp | ComparisonOp | LogicalOp;

export type LodType = 'fixed' | 'include' | 'exclude';

export interface NumberLiteral extends Span {
    kind: 'number';
    value: number;
    // True when written without a decimal point or exponent: 42 is an integer, 42.0 a float
    isInteger: boolean;
}

export interface StringLiteral extends Span {
    kind: 'string';
    value: string;
}

export interface BooleanLiteral extends Span {
    kind: 'boolean';
    value: boolean;
}

export interface NullLiteral extends Span {
    kind: 'null';
}

// #2024-01-31# or #2024-01-31 13:45:00#. value is ISO text ("2024-01-31T13:45:00")
export interface DateLiteral extends Span {
    kind: 'date';
    value: string;
    hasTime: boolean;
}

// [Sales], Sales, or [Orders].[Sales] (qualifier "Orders")
export interface FieldRef extends Span {
    kind: 'field';
    name: string;
    qualifier?: string;
}

// [Parameters].[Top N]
export interface ParameterRef extends Span {
    kind: 'parameter';
    name: string;
}

export interface UnaryExpr extends Span {
    kind: 'unary';
    op: '-' | 'NOT';
    operand: Expr;
}

export interface BinaryExpr extends Span {
    kind: 'binary';
    op: BinaryOp;
    left: Expr;
    right: Expr;
}

// x IN (a, b) and x NOT IN (a, b)
export interface InExpr extends Span {
    kind: 'in';
    operand: Expr;
    values: Expr[];
    negated: boolean;
}

export interface CallExpr extends Span {
    kind: 'call';
    // Upper case, since function names are case-insensitive
    name: string;
    nameSpan: Span;
    args: Expr[];
}

export interface IfExpr extends Span {
    kind: 'if';
    // The IF branch first, then every ELSEIF
    branches: { condition: Expr; then: Expr }[];
    else?: Expr;
}

export interface CaseExpr extends Span {
    kind: 'case';
    subject: Expr;
    whens: { value: Expr; then: Expr }[];
    else?: Expr;
}

// { FIXED [Region] : SUM([Sales]) }. "{ SUM([Sales]) }" is a FIXED with no dims and implicit set.
export interface LodExpr extends Span {
    kind: 'lod';
    type: LodType;
    dims: Expr[];
    body: Expr;
    implicit: boolean;
}

export type Expr =
    | NumberLiteral
    | StringLiteral
    | BooleanLiteral
    | NullLiteral
    | DateLiteral
    | FieldRef
    | ParameterRef
    | UnaryExpr
    | BinaryExpr
    | InExpr
    | CallExpr
    | IfExpr
    | CaseExpr
    | LodExpr;

// The direct children of a node, in source order
export function childrenOf(expr: Expr): Expr[] {
    switch (expr.kind) {
        case 'unary':
            return [expr.operand];
        case 'binary':
            return [expr.left, expr.right];
        case 'in':
            return [expr.operand, ...expr.values];
        case 'call':
            return expr.args;
        case 'if':
            return [
                ...expr.branches.flatMap((branch) => [branch.condition, branch.then]),
                ...(expr.else ? [expr.else] : []),
            ];
        case 'case':
            return [
                expr.subject,
                ...expr.whens.flatMap((when) => [when.value, when.then]),
                ...(expr.else ? [expr.else] : []),
            ];
        case 'lod':
            return [...expr.dims, expr.body];
        default:
            return [];
    }
}
