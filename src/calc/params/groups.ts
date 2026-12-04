// Groups (calculations.md §7): a static mapping from a dimension's members to labels. It is
// row-level and compiles to a CASE. Members in no group keep their own value (as text), or
// all go to "Other" when includeOther is on.
import type { DataType, GroupField, Scalar } from '../../spec/index.ts';
import { scalarLiteral, stringLiteral } from '../sql/quote.ts';

export const OTHER_LABEL = 'Other';

// One group's test on `x`. NULL is a member like any other, so it needs IS NULL.
function membersTest(x: string, members: Scalar[], dataType: DataType): string | undefined {
    const values = members.filter((member) => member !== null);
    const parts: string[] = [];
    if (values.length > 0) {
        parts.push(`${x} IN (${values.map((value) => scalarLiteral(value, dataType)).join(', ')})`);
    }
    if (values.length < members.length) parts.push(`${x} IS NULL`);
    if (parts.length === 0) return undefined;
    return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

// The group label of `x` (an SQL expression of type `dataType`), always text
export function groupSql(x: string, field: GroupField, dataType: DataType): string {
    const whens: string[] = [];
    for (const group of field.groups) {
        const test = membersTest(x, group.members, dataType);
        if (test) whens.push(`WHEN ${test} THEN ${stringLiteral(group.label)}`);
    }
    const otherwise = field.includeOther
        ? stringLiteral(OTHER_LABEL)
        : dataType === 'string'
          ? x
          : `CAST(${x} AS VARCHAR)`;
    if (whens.length === 0) return otherwise;
    return `CASE ${whens.join(' ')} ELSE ${otherwise} END`;
}

// The same mapping in JS, for tests and the group dialog's preview
export function groupOf(value: Scalar, field: GroupField): string | null {
    for (const group of field.groups) {
        if (group.members.some((member) => member === value)) return group.label;
    }
    if (field.includeOther) return OTHER_LABEL;
    return value === null ? null : String(value);
}

// Members can only be in one group: the first group wins in SQL, so the dialog moves a
// member out of its old group when it joins a new one
export function assignMembers(
    groups: GroupField['groups'],
    label: string,
    members: Scalar[],
): GroupField['groups'] {
    const picked = new Set(members);
    const rest = groups
        .map((group) => ({
            ...group,
            members: group.members.filter((member) => !picked.has(member)),
        }))
        .filter((group) => group.members.length > 0 && group.label !== label);
    const existing = groups.find((group) => group.label === label);
    const kept = existing ? existing.members.filter((member) => !picked.has(member)) : [];
    return [...rest, { label, members: [...kept, ...members] }];
}
