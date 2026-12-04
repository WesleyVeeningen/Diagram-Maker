// Step 8: table calcs on the marks, in JS (architecture.md §7.4). For each calc:
// 1. Split the marks into partitions by the partitioning columns.
// 2. Order each partition along the addressing (the order keys).
// 3. Evaluate the expression over the partition and write it to a new column.
// The marks come in as the query returned them and are never changed: every calc returns
// new mark objects, so cached query results stay as they were.
import { compareValues } from '../../compiler/assemble.ts';
import type { Scalar } from '../../spec/index.ts';
import { rank, scalarFunctions, windowAggregates, windowExpressionCount } from './functions.ts';
import type { Mark, OrderKey, ResolvedTableCalc, TcExpr } from './types.ts';

// Run the calcs in order. A later calc can read an earlier one's column (nested calcs).
export function evaluateTableCalcs(marks: Mark[], calcs: ResolvedTableCalc[]): Mark[] {
    return calcs.reduce(evaluateTableCalc, marks);
}

export function evaluateTableCalc(marks: Mark[], calc: ResolvedTableCalc): Mark[] {
    const values: Scalar[] = new Array<Scalar>(marks.length).fill(null);
    const compare = orderComparator(calc.orderBy);

    for (const indexes of partitions(marks, calc.partitionBy)) {
        // Array.sort is stable, so marks that tie keep the order the query returned
        indexes.sort((a, b) => compare(marks[a], marks[b]));
        const partition = new Partition(indexes.map((index) => marks[index]));
        const result = partition.evaluate(calc.expr);
        indexes.forEach((index, position) => (values[index] = result[position]));
    }
    return marks.map((mark, index) => ({ ...mark, [calc.column]: values[index] }));
}

// Mark indexes grouped by their partition key, in order of first appearance
export function partitions(marks: Mark[], columns: string[]): number[][] {
    const groups = new Map<string, number[]>();
    marks.forEach((mark, index) => {
        // JSON keeps null apart from "null" and 1 apart from "1"
        const key = JSON.stringify(columns.map((column) => mark[column] ?? null));
        const group = groups.get(key);
        if (group) group.push(index);
        else groups.set(key, [index]);
    });
    return [...groups.values()];
}

// Compares two marks by the order keys. Nulls go last in both directions, like headers.
export function orderComparator(keys: OrderKey[]): (a: Mark, b: Mark) => number {
    const comparators = keys.map((key) => {
        const members = key.members;
        if (members) {
            const position = (value: Scalar) => {
                const at = members.indexOf(value);
                return at === -1 ? members.length : at;
            };
            return (a: Scalar, b: Scalar) => position(a) - position(b) || compareValues(a, b);
        }
        if (key.direction === 'asc') return compareValues;
        return (a: Scalar, b: Scalar) =>
            a === null || b === null ? compareValues(a, b) : compareValues(b, a);
    });
    return (a, b) => {
        for (let i = 0; i < keys.length; i++) {
            const column = keys[i].column;
            const order = comparators[i](a[column] ?? null, b[column] ?? null);
            if (order !== 0) return order;
        }
        return 0;
    };
}

// ---------------------------------------------------------------------------------------
// One partition: every expression evaluates to one value per mark, in addressing order
// ---------------------------------------------------------------------------------------

class Partition {
    private marks: Mark[];
    private size: number;
    private vectors = new Map<TcExpr, Scalar[]>();
    private hasPrevious = new Map<TcExpr, boolean>();
    // PREVIOUS_VALUE: the results so far, while the calc runs mark by mark
    private results: Scalar[] = [];

    constructor(marks: Mark[]) {
        this.marks = marks;
        this.size = marks.length;
    }

    evaluate(expr: TcExpr): Scalar[] {
        if (!this.usesPrevious(expr)) return this.vector(expr);
        // PREVIOUS_VALUE reads this calc's own result for the mark before, so the
        // calc runs one mark at a time
        this.results = [];
        for (let i = 0; i < this.size; i++) this.results.push(this.at(expr, i));
        return this.results;
    }

    private usesPrevious(expr: TcExpr): boolean {
        let found = this.hasPrevious.get(expr);
        if (found === undefined) {
            found =
                (expr.op === 'call' && expr.fn === 'PREVIOUS_VALUE') ||
                children(expr).some((child) => this.usesPrevious(child));
            this.hasPrevious.set(expr, found);
        }
        return found;
    }

    // The value of an expression for every mark of the partition
    private vector(expr: TcExpr): Scalar[] {
        let values = this.vectors.get(expr);
        if (!values) {
            values = this.compute(expr);
            this.vectors.set(expr, values);
        }
        return values;
    }

    private fill(value: Scalar): Scalar[] {
        return new Array<Scalar>(this.size).fill(value);
    }

    private compute(expr: TcExpr): Scalar[] {
        switch (expr.op) {
            case 'column':
                return this.marks.map((mark) => mark[expr.column] ?? null);
            case 'value':
                return this.fill(expr.value);
            case 'call':
                return this.call(expr.fn, expr.args);
            default: {
                // Operators, IN, IF and CASE work mark by mark
                const result: Scalar[] = [];
                for (let i = 0; i < this.size; i++) result.push(this.at(expr, i));
                return result;
            }
        }
    }

    // The value of an expression for mark i. Only operators and scalar functions are
    // worked out per mark; anything else comes from its vector.
    private at(expr: TcExpr, i: number): Scalar {
        switch (expr.op) {
            case 'unary': {
                const value = this.at(expr.operand, i);
                if (expr.operator === '-') return typeof value === 'number' ? -value : null;
                return typeof value === 'boolean' ? !value : null;
            }
            case 'binary':
                return binary(expr.operator, this.at(expr.left, i), this.at(expr.right, i));
            case 'in': {
                const value = this.at(expr.operand, i);
                if (value === null) return null;
                const listed = expr.values.map((item) => this.at(item, i));
                let found: boolean | null = listed.some((item) => equal(value, item));
                // Like SQL: not found, but the list had a NULL, is unknown
                if (!found && listed.includes(null)) found = null;
                return found === null ? null : found !== expr.negated;
            }
            case 'if': {
                for (const branch of expr.branches) {
                    if (this.at(branch.condition, i) === true) return this.at(branch.then, i);
                }
                return expr.else ? this.at(expr.else, i) : null;
            }
            case 'case': {
                const subject = this.at(expr.subject, i);
                for (const when of expr.whens) {
                    if (equal(subject, this.at(when.value, i))) return this.at(when.then, i);
                }
                return expr.else ? this.at(expr.else, i) : null;
            }
            case 'call':
                if (expr.fn === 'PREVIOUS_VALUE') {
                    return i === 0 ? this.at(expr.args[0], 0) : this.results[i - 1];
                }
                if (this.usesPrevious(expr) && scalarFunctions[expr.fn]) {
                    return scalarFunctions[expr.fn](expr.args.map((arg) => this.at(arg, i)));
                }
                return this.vector(expr)[i];
            default:
                return this.vector(expr)[i];
        }
    }

    // --- Functions ---

    private call(fn: string, args: TcExpr[]): Scalar[] {
        const n = this.size;
        if (fn.startsWith('RUNNING_')) return running(fn.slice(8), this.vector(args[0]));
        if (fn.startsWith('WINDOW_')) return this.window(fn.slice(7), args);
        if (fn.startsWith('RANK')) {
            const kinds = {
                RANK: 'competition',
                RANK_MODIFIED: 'modified',
                RANK_DENSE: 'dense',
                RANK_UNIQUE: 'unique',
                RANK_PERCENTILE: 'percentile',
            } as const;
            const kind = kinds[fn as keyof typeof kinds];
            const order = args[1] ? this.vector(args[1])[0] : undefined;
            const fallback = kind === 'percentile' ? 'asc' : 'desc';
            const direction = order === 'asc' || order === 'desc' ? order : fallback;
            return rank(this.vector(args[0]), direction, kind);
        }

        switch (fn) {
            case 'LOOKUP': {
                const values = this.vector(args[0]);
                const offsets = this.vector(args[1]);
                return values.map((_, i) => {
                    const offset = offsets[i];
                    if (typeof offset !== 'number') return null;
                    const j = i + Math.trunc(offset);
                    return j >= 0 && j < n ? values[j] : null;
                });
            }
            case 'INDEX':
                return this.marks.map((_, i) => i + 1);
            case 'FIRST':
                return this.marks.map((_, i) => (i === 0 ? 0 : -i));
            case 'LAST':
                return this.marks.map((_, i) => n - 1 - i);
            case 'SIZE':
                return this.fill(n);
        }

        const scalar = scalarFunctions[fn];
        if (!scalar) throw new Error(`${fn} can't run on the marks`);
        const vectors = args.map((arg) => this.vector(arg));
        return this.marks.map((_, i) => scalar(vectors.map((vector) => vector[i])));
    }

    // WINDOW_X(expression, [second expression,] start, end): the aggregate of the marks
    // from offset start to offset end around each mark. The window shrinks at the edges of
    // the partition. Without bounds it is the whole partition.
    private window(name: string, args: TcExpr[]): Scalar[] {
        const aggregate = windowAggregates[name];
        const count = windowExpressionCount(name);
        const values = this.vector(args[0]);
        const extra = args.slice(1, count).map((arg) => this.vector(arg));
        const [startArg, endArg] = args.slice(count);
        const n = this.size;

        if (!startArg) return this.fill(aggregate(values, extra));
        const starts = this.vector(startArg);
        const ends = endArg ? this.vector(endArg) : this.marks.map((_, i) => n - 1 - i);
        return values.map((_, i) => {
            const start = starts[i];
            const end = ends[i];
            if (typeof start !== 'number' || typeof end !== 'number') return null;
            const from = Math.max(0, i + Math.trunc(start));
            const to = Math.min(n - 1, i + Math.trunc(end));
            const slice = (vector: Scalar[]) => (from > to ? [] : vector.slice(from, to + 1));
            return aggregate(slice(values), extra.map(slice));
        });
    }
}

function children(expr: TcExpr): TcExpr[] {
    switch (expr.op) {
        case 'unary':
            return [expr.operand];
        case 'binary':
            return [expr.left, expr.right];
        case 'in':
            return [expr.operand, ...expr.values];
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
        case 'call':
            return expr.args;
        default:
            return [];
    }
}

// RUNNING_X: the aggregate of every mark from the start of the partition up to this one.
// Nulls are skipped, so a running sum stays NULL until the first value.
function running(name: string, values: Scalar[]): Scalar[] {
    const result: Scalar[] = [];
    let total = 0;
    let count = 0;
    let best: Scalar = null;
    for (const value of values) {
        if (value !== null) {
            count++;
            if (typeof value === 'number') total += value;
            if (
                best === null ||
                (name === 'MIN' && compareValues(value, best) < 0) ||
                (name === 'MAX' && compareValues(value, best) > 0)
            ) {
                best = value;
            }
        }
        switch (name) {
            case 'SUM':
                result.push(count === 0 ? null : total);
                break;
            case 'AVG':
                result.push(count === 0 ? null : total / count);
                break;
            case 'COUNT':
                result.push(count);
                break;
            default:
                result.push(best);
        }
    }
    return result;
}

// ---------------------------------------------------------------------------------------
// Operators, with the semantics of src/calc/sql
// ---------------------------------------------------------------------------------------

function equal(a: Scalar, b: Scalar): boolean {
    return a !== null && b !== null && compareValues(a, b) === 0;
}

const isoDate = /^\d{4}-\d{2}-\d{2}/;
const isDate = (value: Scalar): value is string => typeof value === 'string' && isoDate.test(value);
const DAY = 86_400_000;

function epoch(value: string): number {
    return Date.parse(value.length === 10 ? `${value}T00:00:00Z` : `${value}Z`);
}

// date + days keeps the date's own form: whole days on a date, a time on a datetime
function addDays(date: string, days: number): string | null {
    const time = epoch(date) + days * DAY;
    if (!Number.isFinite(time)) return null;
    const iso = new Date(time).toISOString();
    return date.length === 10 && Number.isInteger(days) ? iso.slice(0, 10) : iso.slice(0, 19);
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
    switch (op) {
        // Three-valued logic
        case 'AND':
            if (a === false || b === false) return false;
            return a === null || b === null ? null : true;
        case 'OR':
            if (a === true || b === true) return true;
            return a === null || b === null ? null : false;
    }

    if (a === null || b === null) return null;
    switch (op) {
        case '=':
            return compareValues(a, b) === 0;
        case '<>':
            return compareValues(a, b) !== 0;
        case '<':
            return compareValues(a, b) < 0;
        case '<=':
            return compareValues(a, b) <= 0;
        case '>':
            return compareValues(a, b) > 0;
        case '>=':
            return compareValues(a, b) >= 0;
        case '+':
            if (isDate(a) && typeof b === 'number') return addDays(a, b);
            if (isDate(b) && typeof a === 'number') return addDays(b, a);
            if (typeof a === 'string' && typeof b === 'string') return a + b;
            break;
        case '-':
            if (isDate(a) && isDate(b)) {
                const days = (epoch(a) - epoch(b)) / DAY;
                return a.length === 10 && b.length === 10 ? Math.round(days) : days;
            }
            if (isDate(a) && typeof b === 'number') return addDays(a, -b);
            break;
    }

    if (typeof a !== 'number' || typeof b !== 'number') return null;
    let result: number;
    switch (op) {
        case '+':
            result = a + b;
            break;
        case '-':
            result = a - b;
            break;
        case '*':
            result = a * b;
            break;
        case '/':
            if (b === 0) return null;
            result = a / b;
            break;
        case '%':
            if (b === 0) return null;
            result = a % b;
            break;
        case '^':
            result = a ** b;
            break;
        default:
            return null;
    }
    return Number.isFinite(result) ? result : null;
}
