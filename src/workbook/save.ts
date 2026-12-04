// Saving a workbook as .dmw text: the spec as JSON, nothing else.
import type { Workbook } from '../spec/index.ts';

// Object keys sorted at every level, arrays kept in order. Helpers build objects with
// spreads in different orders, so sorting keeps a re-saved file's diff down to what the
// user actually changed.
function sortKeys(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (typeof value !== 'object' || value === null) return value;

    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
        sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
}

// Workbook -> .dmw text. Two-space JSON with a trailing newline, so it reads well in git.
export function saveWorkbook(workbook: Workbook): string {
    return JSON.stringify(sortKeys(workbook), null, 2) + '\n';
}
