// Opening .dmw text: parse the JSON, lift it to the current version, check it against the
// schema (both in migrate) and then run validate() for the rules the schema can't express.
import {
    migrate,
    migrations,
    validate,
    type Diagnostic,
    type Migration,
    type Workbook,
} from '../spec/index.ts';
import { joinStories, splitStories } from '../stories/file.ts';

// What opening gives back. A file that can't be read at all fails with diagnostics. A file
// that reads fine opens even when validate() finds problems (a sheet pointing at a removed
// field, say), so the user can see them and fix them, like Tableau marks a broken sheet
// instead of refusing the whole workbook. Those problems come back as `diagnostics`.
export type Result<T> =
    { ok: true; value: T; diagnostics: Diagnostic[] } | { ok: false; diagnostics: Diagnostic[] };

export interface OpenOptions {
    // Only swapped out by tests, to try a migration that doesn't exist yet
    migrations?: Migration[];
}

export function fail<T>(message: string, path: Diagnostic['path'] = []): Result<T> {
    return { ok: false, diagnostics: [{ severity: 'error', message, path }] };
}

// .dmw text -> the current Workbook, or why it can't be opened
export function openWorkbook(text: string, options: OpenOptions = {}): Result<Workbook> {
    // Parse the JSON. Some editors put a byte order mark in front.
    let raw: unknown;
    try {
        raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
        return fail(`This file isn't a workbook: it isn't valid JSON (${errorMessage(error)})`);
    }

    // Stories (#33) aren't in the spec yet: they come off before the schema sees the file and
    // go back on after it (src/stories/file.ts)
    const split = splitStories(raw);

    // Lift it to the current version and check it against the schema. A migration step that
    // trips over a malformed old file throws its own error, so catch everything here.
    let workbook: Workbook;
    try {
        workbook = migrate(split.spec, options.migrations ?? migrations);
    } catch (error) {
        return fail(errorMessage(error));
    }

    const diagnostics = validate(workbook);
    const joined = joinStories(workbook, split);
    return {
        ok: true,
        value: joined.workbook,
        diagnostics: [...diagnostics, ...joined.diagnostics],
    };
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
