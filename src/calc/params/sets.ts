// Sets (calculations.md §6): a subset of one dimension's members. In the view a set is a
// row-level boolean, shown as In / Out (architecture.md §7.6):
//
// - fixed:     <dim> IN (<members>), never NULL
// - condition: a step 4 CTE over ctx with the members whose aggregate passes, and the
//   membership test EXISTS (... IS NOT DISTINCT FROM <dim>), so a NULL member can be In
// - topN:      the same CTE, ordered by the aggregate and cut at N (N can be a parameter).
//   Ties go to the member that sorts first, like the Top N filter.
// - combined:  the two membership tests joined with OR / AND / AND NOT
//
// The compiler (extensions.ts) gives this file the SQL of fields and aggregates through
// SetEnv, so this file never needs to know which stage it is in.
import type {
    Aggregation,
    Comparison,
    DataType,
    Parameter,
    Scalar,
    SetField,
} from '../../spec/index.ts';
import { quoteId, scalarLiteral } from '../sql/quote.ts';
import { resolveCount, resolveNumber, type Resolved } from './parameters.ts';

export const IN_LABEL = 'In';
export const OUT_LABEL = 'Out';

// Column of a set CTE that holds the members
export const SET_MEMBER_COLUMN = 'm';
const CTE_PREFIX = '$set_';

// The CTE that holds a computed set's members
export function setCteName(setId: string): string {
    return `${CTE_PREFIX}${setId}`;
}

// Set ids whose CTE the SQL reads. The names are quoted identifiers, so a string literal
// can't be mistaken for one (it would be single-quoted).
export function setCtesReadBy(sql: string): string[] {
    const ids = new Set<string>();
    const pattern = /"\$set_((?:[^"]|"")+)"/g;
    for (const match of sql.matchAll(pattern)) ids.add(match[1].replaceAll('""', '"'));
    return [...ids];
}

export function isComputedSet(set: SetField): boolean {
    return set.definition.kind === 'condition' || set.definition.kind === 'topN';
}

export interface SetEnv {
    parameters: Parameter[];
    findSet(id: string): SetField | undefined;
    // One row's value of the field the set is on, and its type
    dimension(fieldId: string): Resolved<{ sql: string; dataType: DataType }>;
    // An aggregate of a field per member, like SUM("sales")
    aggregate(fieldId: string, aggregation: Aggregation): Resolved<string>;
    // A boolean formula per member, like SUM([Sales]) > 600. Must aggregate.
    formula(formula: string): Resolved<string>;
}

function fixedTest(x: string, members: Scalar[], dataType: DataType): string {
    const values = members.filter((member) => member !== null);
    const parts: string[] = [];
    if (values.length > 0) {
        const list = values.map((value) => scalarLiteral(value, dataType)).join(', ');
        parts.push(`COALESCE(${x} IN (${list}), FALSE)`);
    }
    if (values.length < members.length) parts.push(`${x} IS NULL`);
    if (parts.length === 0) return 'FALSE';
    return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

function computedTest(x: string, setId: string): string {
    const m = quoteId(SET_MEMBER_COLUMN);
    return `EXISTS (SELECT 1 FROM ${quoteId(setCteName(setId))} WHERE ${m} IS NOT DISTINCT FROM ${x})`;
}

// The row-level In/Out test of a set: TRUE or FALSE, never NULL
export function setMembershipSql(
    set: SetField,
    env: SetEnv,
    seen: string[] = [],
): Resolved<string> {
    if (seen.includes(set.id)) {
        return { ok: false, error: `Set "${set.name}" is combined with itself` };
    }
    const { definition } = set;
    if (definition.kind === 'combined') {
        const parts: string[] = [];
        for (const id of [definition.left, definition.right]) {
            const inner = env.findSet(id);
            if (!inner) return { ok: false, error: `Set "${set.name}" combines a missing set` };
            if (inner.of !== set.of) {
                return {
                    ok: false,
                    error: `Set "${set.name}" combines sets on different fields`,
                };
            }
            const test = setMembershipSql(inner, env, [...seen, set.id]);
            if (!test.ok) return test;
            parts.push(test.value);
        }
        const [left, right] = parts;
        const ops = {
            union: `(${left} OR ${right})`,
            intersect: `(${left} AND ${right})`,
            leftExcept: `(${left} AND NOT ${right})`,
            rightExcept: `(${right} AND NOT ${left})`,
        };
        return { ok: true, value: ops[definition.op] };
    }

    const dimension = env.dimension(set.of);
    if (!dimension.ok) return { ok: false, error: `Set "${set.name}": ${dimension.error}` };
    const { sql, dataType } = dimension.value;
    if (definition.kind === 'fixed') {
        try {
            return { ok: true, value: fixedTest(sql, definition.members, dataType) };
        } catch (error) {
            return { ok: false, error: `Set "${set.name}": ${(error as Error).message}` };
        }
    }
    return { ok: true, value: computedTest(sql, set.id) };
}

const comparisons: Record<Comparison, string> = {
    '=': '=',
    '<>': '<>',
    '<': '<',
    '<=': '<=',
    '>': '>',
    '>=': '>=',
};

// The body of a computed set's CTE over `relation` (ctx, or what stands in for it)
export function setCteSql(set: SetField, relation: string, env: SetEnv): Resolved<string> {
    const { definition } = set;
    const fail = (error: string): Resolved<string> => ({
        ok: false,
        error: `Set "${set.name}": ${error}`,
    });
    const dimension = env.dimension(set.of);
    if (!dimension.ok) return fail(dimension.error);
    const m = quoteId(SET_MEMBER_COLUMN);
    const select = `SELECT ${dimension.value.sql} AS ${m}\nFROM ${relation}\nGROUP BY ALL`;

    if (definition.kind === 'topN') {
        const n = resolveCount(definition.n, env.parameters);
        if (!n.ok) return fail(n.error);
        const by = env.aggregate(definition.by, definition.aggregation);
        if (!by.ok) return fail(by.error);
        const direction = definition.direction === 'top' ? 'DESC' : 'ASC';
        return {
            ok: true,
            value: `${select}\nORDER BY ${by.value} ${direction} NULLS LAST, ${m} ASC NULLS LAST\nLIMIT ${n.value}`,
        };
    }

    if (definition.kind === 'condition') {
        const { condition } = definition;
        if (condition.kind === 'formula') {
            const test = env.formula(condition.formula);
            if (!test.ok) return fail(test.error);
            return { ok: true, value: `${select}\nHAVING COALESCE(${test.value}, FALSE)` };
        }
        const by = env.aggregate(condition.by, condition.aggregation);
        if (!by.ok) return fail(by.error);
        const value = resolveNumber(condition.value, env.parameters);
        if (!value.ok) return fail(value.error);
        const literal = scalarLiteral(
            value.value,
            Number.isInteger(value.value) ? 'integer' : 'float',
        );
        return {
            ok: true,
            value: `${select}\nHAVING ${by.value} ${comparisons[condition.op]} ${literal}`,
        };
    }
    return fail('only conditions and Top N sets have their own query');
}

// Combined sets in JS, for tests and the set dialog's preview
export function combineMembers<T>(
    left: T[],
    right: T[],
    op: 'union' | 'intersect' | 'leftExcept' | 'rightExcept',
): T[] {
    const l = new Set(left);
    const r = new Set(right);
    switch (op) {
        case 'union':
            return [...l, ...right.filter((member) => !l.has(member))];
        case 'intersect':
            return left.filter((member) => r.has(member));
        case 'leftExcept':
            return left.filter((member) => !r.has(member));
        case 'rightExcept':
            return right.filter((member) => !l.has(member));
    }
}

// How a set's boolean shows in headers and legends
export function inOutLabel(value: Scalar): string {
    if (value === true) return IN_LABEL;
    if (value === false) return OUT_LABEL;
    return String(value);
}
