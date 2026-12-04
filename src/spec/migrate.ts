// Opening files written by older versions. Each migration lifts raw JSON exactly one
// version up. They run in order until the file is at CURRENT_VERSION, then the result is
// checked against the schema.
//
// Never edit a migration once it has shipped: files out there depend on it. Fix forward
// with a new one instead.
import { CURRENT_VERSION, workbookSchema, type Workbook } from './workbook.ts';

export interface Migration {
    from: number;
    to: number;
    up(raw: unknown): unknown;
    // Shapes the file keeps in more than one place get a hook of their own, so a migration
    // that changes one can't miss a copy. Each runs after `up` on every `Filter` (sheets and
    // story point patches) or `SetDefinition` (set fields and story points); see FILTERS and
    // SET_DEFINITIONS. Data source filters are another shape, and conditions they share
    // with `Filter` are lifted in `up`. So is anything a migration moves somewhere else.
    filter?(raw: unknown): unknown;
    setDefinition?(raw: unknown): unknown;
}

// Where a path step goes: a key, every item of an array, or every value of a record
type Step = string | '[]' | '{}';

// The paths below are where the current version keeps these shapes. A version that moves
// them must key the tables by version instead of editing them, or the hooks of migrations
// that already shipped would look in the wrong place.

// Filters: on sheets, and in the patches story points lay over sheets
const FILTERS: Step[][] = [
    ['sheets', '[]', 'filters', '[]'],
    ['stories', '[]', 'points', '[]', 'state', 'filters', '{}', 'set', '[]'],
];

// Set definitions: on set fields, and the members story points pick (per data source, per
// set field). Only set fields have a `definition`.
const SET_DEFINITIONS: Step[][] = [
    ['dataSources', '[]', 'fields', '[]', 'definition'],
    ['stories', '[]', 'points', '[]', 'state', 'sets', '{}', '{}'],
];

// The real registry. Empty while 1 is the only version: a v1 file is opened as is.
export const migrations: Migration[] = [];

export class MigrationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'MigrationError';
    }
}

// Files from before the version field existed are treated as version 0
function readVersion(raw: unknown): number {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new MigrationError('A workbook must be a JSON object');
    }
    const version = (raw as { version?: unknown }).version;
    if (version === undefined) return 0;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
        throw new MigrationError(`"${String(version)}" is not a valid workbook version`);
    }
    return version;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// `value` with `lift` applied to whatever `path` leads to. Parts that aren't there, or have
// another shape, are left alone: the schema check after the migrations reports them.
function mapAt(value: unknown, path: Step[], lift: (raw: unknown) => unknown): unknown {
    if (path.length === 0) return lift(value);
    const [step, ...rest] = path;
    if (step === '[]') {
        return Array.isArray(value) ? value.map((item) => mapAt(item, rest, lift)) : value;
    }
    if (!isRecord(value)) return value;
    if (step === '{}') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, mapAt(item, rest, lift)]),
        );
    }
    if (!Object.hasOwn(value, step)) return value;
    return { ...value, [step]: mapAt(value[step], rest, lift) };
}

function liftAll(value: unknown, paths: Step[][], lift: (raw: unknown) => unknown): unknown {
    return paths.reduce((current, path) => mapAt(current, path, lift), value);
}

// Parsed JSON of any known version -> a valid current Workbook. Throws MigrationError when
// the file is from a newer app, a migration step is missing, or the result doesn't match
// the schema. `registry` is only swapped out by tests.
export function migrate(raw: unknown, registry: Migration[] = migrations): Workbook {
    let version = readVersion(raw);
    if (version > CURRENT_VERSION) {
        throw new MigrationError(
            `This workbook was saved by a newer version (file version ${version}, this app reads up to ${CURRENT_VERSION})`,
        );
    }

    let current = raw;
    while (version < CURRENT_VERSION) {
        const step = registry.find((migration) => migration.from === version);
        if (!step) throw new MigrationError(`No migration from version ${version}`);
        if (step.to !== version + 1) {
            throw new MigrationError(`Migration from ${step.from} must go to ${step.from + 1}`);
        }
        current = step.up(current);
        if (step.filter) current = liftAll(current, FILTERS, step.filter);
        if (step.setDefinition) current = liftAll(current, SET_DEFINITIONS, step.setDefinition);
        version = step.to;
    }

    const result = workbookSchema.safeParse(current);
    if (!result.success) {
        const issues = result.error.issues
            .slice(0, 5)
            .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
            .join('; ');
        throw new MigrationError(`The workbook doesn't match the spec: ${issues}`);
    }
    return result.data;
}
