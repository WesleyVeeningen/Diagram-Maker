// From what a chart drew to what the engine reads: the view's query columns become
// MarkFields, and each mark (by key) gets its values from the row it was drawn from.
import type { QueryColumn, Row } from '../../compiler/index.ts';
import { isGeneratedField } from '../../spec/index.ts';
import type { ActionMark, MarkField, MarkKey } from './types.ts';

// The bits of a scene mark this needs (render's SceneMark has them all)
export interface DrawnMark {
    key: MarkKey;
    keyId: string;
    // Index into the rows
    row: number;
}

export interface DrawnView {
    columns: readonly QueryColumn[];
    rows: readonly Row[];
}

export function markFields(columns: readonly QueryColumn[]): {
    fields: MarkField[];
    names: string[];
} {
    const used = columns.filter((c) => !isGeneratedField(c.field));
    return {
        fields: used.map((c) => ({
            field: c.field,
            ...(c.date ? { date: c.date } : {}),
            role: c.role,
            ...(c.aggregation ? { aggregation: c.aggregation } : {}),
            dataType: c.dataType,
        })),
        names: used.map((c) => c.name),
    };
}

// The marks with these keys (every mark when no keys are given), one per drawn row
export function describeMarks(
    view: DrawnView,
    drawn: readonly DrawnMark[],
    keys?: readonly MarkKey[],
): { fields: MarkField[]; marks: ActionMark[] } {
    const { fields, names } = markFields(view.columns);
    const wanted = keys && new Set(keys.map((key) => JSON.stringify(key)));
    const seen = new Set<number>();
    const marks: ActionMark[] = [];
    for (const mark of drawn) {
        if (wanted && !wanted.has(mark.keyId)) continue;
        if (seen.has(mark.row)) continue;
        const row = view.rows[mark.row];
        if (!row) continue;
        seen.add(mark.row);
        marks.push({ key: mark.key, values: names.map((name) => row[name] ?? null) });
    }
    return { fields, marks };
}
