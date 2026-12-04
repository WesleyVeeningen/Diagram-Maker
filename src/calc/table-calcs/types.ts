// The shapes table calcs pass from compile() to assemble(). Everything here is plain data,
// so a plan can be stored, compared in tests and run without the compiler.
import type { BinaryOp } from '../ast.ts';
import type { Scalar } from '../../spec/index.ts';

// A row of the marks table, keyed by column name (the compiler's Row)
export type Mark = Record<string, Scalar>;

// A table calc expression, evaluated on the marks of one partition at a time.
// - column: a value the marks query already has, like SUM(Sales) for this mark, a TOTAL()
//   joined in by partition, or the result of a nested table calc that ran before this one
// - call: a table calc function (RUNNING_SUM, LOOKUP, RANK, ...) or a scalar function on
//   top of one (ZN, ABS, ROUND, ...). Names are upper case, like the catalog.
export type TcExpr =
    | { op: 'column'; column: string }
    | { op: 'value'; value: Scalar }
    | { op: 'unary'; operator: '-' | 'NOT'; operand: TcExpr }
    | { op: 'binary'; operator: BinaryOp; left: TcExpr; right: TcExpr }
    | { op: 'in'; operand: TcExpr; values: TcExpr[]; negated: boolean }
    | { op: 'if'; branches: { condition: TcExpr; then: TcExpr }[]; else?: TcExpr }
    | { op: 'case'; subject: TcExpr; whens: { value: TcExpr; then: TcExpr }[]; else?: TcExpr }
    | { op: 'call'; fn: string; args: TcExpr[] };

// How the marks inside one partition are ordered: by each key in turn, nulls last.
// `members` puts listed values first in that order (Measure Names, a manual sort).
export interface OrderKey {
    column: string;
    direction: 'asc' | 'desc';
    members?: Scalar[];
}

// One table calc, ready to run: partition the marks by `partitionBy`, order each partition
// by `orderBy`, evaluate `expr` and write the result to `column`.
export interface ResolvedTableCalc {
    column: string;
    expr: TcExpr;
    partitionBy: string[];
    orderBy: OrderKey[];
}
