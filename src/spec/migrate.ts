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
}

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
