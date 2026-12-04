// Highlight actions: no query and nothing removed. The engine says which values stand out;
// each target chart works out which of its own marks those are (highlightKeys) and dims
// the rest through the renderer's highlight.
import { isGeneratedField, type Action } from '../../spec/index.ts';
import type { ActionEvent, ActionMark, HighlightMatch, MarkField, MarkKey } from './types.ts';
import { datePartOf, distinctTuples, sameRef, tupleKey } from './values.ts';

export type HighlightAction = Extract<Action, { kind: 'highlight' }>;

// A key no mark has: it dims every mark when the target has the fields but none of the
// values. A mark's key is its dimension values, and no data holds this one.
export const NO_MATCH_KEY: MarkKey = ['\u0000dm:no-match'];

const isDate = (field: { dataType: string }) =>
    field.dataType === 'date' || field.dataType === 'datetime';

// What the selected marks highlight, or null when there is nothing to match on
export function highlightMatch(action: HighlightAction, event: ActionEvent): HighlightMatch | null {
    if (event.marks.length === 0) return null;
    const dims = event.fields.flatMap((field, index) =>
        field.role === 'dimension' && !isGeneratedField(field.field) ? [{ field, index }] : [],
    );
    const mode = action.fields;
    const chosen =
        mode.mode === 'all'
            ? dims
            : mode.mode === 'selected'
              ? dims.filter(({ field }) => mode.fields.includes(field.field))
              : dims.filter(({ field }) => isDate(field));
    if (chosen.length === 0) return null;

    return {
        fields: chosen.map(({ field }) => ({
            field: field.field,
            ...(field.date ? { date: field.date } : {}),
            dataType: field.dataType,
        })),
        tuples: distinctTuples(
            event.marks.map((mark) => chosen.map(({ index }) => mark.values[index])),
        ),
        ...(mode.mode === 'dates' ? { part: mode.part } : {}),
    };
}

// Which target columns a match field compares with: the same field cut the same way, or
// for Dates and times any cut of the same date field
function counterparts(
    match: HighlightMatch,
    matchIndex: number,
    targetFields: readonly MarkField[],
): number[] {
    const source = match.fields[matchIndex];
    // A date part only compares with the same part, or with a date it can be read from
    const part = match.part;
    const readable = (date: MarkField['date']) =>
        !part || date?.mode !== 'part' || date.part === part;
    if (!readable(source.date)) return [];
    return targetFields.flatMap((target, index) => {
        if (target.role !== 'dimension') return [];
        if (part)
            return target.field === source.field && isDate(target) && readable(target.date)
                ? [index]
                : [];
        return sameRef(source, target) ? [index] : [];
    });
}

// The keys of the target's marks that stand out. Null when no match applies to this
// target (none of its fields are in the view), so the target isn't dimmed at all.
export function highlightKeys(
    matches: readonly HighlightMatch[],
    targetFields: readonly MarkField[],
    targetMarks: readonly ActionMark[],
): MarkKey[] | null {
    let applies = false;
    const keys = new Map<string, MarkKey>();

    for (const match of matches) {
        const pairs = match.fields
            .map((_, i) => ({ i, targets: counterparts(match, i, targetFields) }))
            .filter((p) => p.targets.length > 0);
        if (pairs.length === 0) continue;
        applies = true;

        if (match.part) {
            const part = match.part;
            const wanted = new Set(
                match.tuples.map((tuple) =>
                    tupleKey(
                        pairs.map(
                            ({ i }) => datePartOf(tuple[i], match.fields[i].date, part) ?? null,
                        ),
                    ),
                ),
            );
            for (const mark of targetMarks) {
                // Every cut of a date field on the target must land on the same part
                const ok = pairs.every(({ targets }) => {
                    const parts = targets.map((t) =>
                        datePartOf(mark.values[t], targetFields[t].date, part),
                    );
                    return parts.every((p) => p !== undefined && p === parts[0]);
                });
                if (!ok) continue;
                const mine = pairs.map(
                    ({ targets }) =>
                        datePartOf(mark.values[targets[0]], targetFields[targets[0]].date, part) ??
                        null,
                );
                if (wanted.has(tupleKey(mine))) keys.set(tupleKey(mark.key), mark.key);
            }
            continue;
        }

        const wanted = new Set(
            match.tuples.map((tuple) => tupleKey(pairs.map(({ i }) => tuple[i]))),
        );
        for (const mark of targetMarks) {
            const mine = pairs.map(({ targets }) => mark.values[targets[0]]);
            if (wanted.has(tupleKey(mine))) keys.set(tupleKey(mark.key), mark.key);
        }
    }

    if (!applies) return null;
    return keys.size > 0 ? [...keys.values()] : [NO_MATCH_KEY];
}
