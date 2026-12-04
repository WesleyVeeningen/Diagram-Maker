// Prints an AST as a compact S-expression, like (+ 1 (* 2 3)). Used by the tests to assert
// precedence and structure without spelling out spans, and handy when debugging.
import type { Expr } from './ast.ts';

export function toSExpr(expr: Expr): string {
    switch (expr.kind) {
        case 'number':
            return expr.isInteger ? String(expr.value) : `${expr.value}f`;
        case 'string':
            return JSON.stringify(expr.value);
        case 'boolean':
            return expr.value ? 'TRUE' : 'FALSE';
        case 'null':
            return 'NULL';
        case 'date':
            return `#${expr.value}#`;
        case 'field':
            return expr.qualifier === undefined
                ? `[${expr.name}]`
                : `[${expr.qualifier}].[${expr.name}]`;
        case 'parameter':
            return `[Parameters].[${expr.name}]`;
        case 'unary':
            return `(${expr.op} ${toSExpr(expr.operand)})`;
        case 'binary':
            return `(${expr.op} ${toSExpr(expr.left)} ${toSExpr(expr.right)})`;
        case 'in':
            return `(${expr.negated ? 'NOT IN' : 'IN'} ${toSExpr(expr.operand)} ${expr.values.map(toSExpr).join(' ')})`;
        case 'call':
            return `(${[expr.name, ...expr.args.map(toSExpr)].join(' ')})`;
        case 'if': {
            const parts = expr.branches.map(
                (branch) => `${toSExpr(branch.condition)} ${toSExpr(branch.then)}`,
            );
            if (expr.else) parts.push(`ELSE ${toSExpr(expr.else)}`);
            return `(IF ${parts.join(' ')})`;
        }
        case 'case': {
            const parts = expr.whens.map((when) => `${toSExpr(when.value)} ${toSExpr(when.then)}`);
            if (expr.else) parts.push(`ELSE ${toSExpr(expr.else)}`);
            return `(CASE ${toSExpr(expr.subject)} ${parts.join(' ')})`;
        }
        case 'lod': {
            const dims = expr.dims.map(toSExpr).join(' ');
            return `{${expr.type.toUpperCase()} (${dims}) ${toSExpr(expr.body)}}`;
        }
    }
}
