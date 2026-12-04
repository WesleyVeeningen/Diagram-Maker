import { examples, type Migration, type Workbook } from '../spec/index.ts';
import { openWorkbook } from './open.ts';
import { saveWorkbook } from './save.ts';

const workbook = examples[0].workbook;

// Open and expect success, so the tests can look at the workbook directly
function openOk(text: string, migrations?: Migration[]): Workbook {
    const result = openWorkbook(text, { migrations });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
    return result.value;
}

function openError(text: string, migrations?: Migration[]): string {
    const result = openWorkbook(text, { migrations });
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].severity).toBe('error');
    return result.diagnostics[0].message;
}

describe('save -> open', () => {
    it.each(examples.map((example) => [example.id, example.title, example.workbook] as const))(
        'gives the same spec back for %s (%s)',
        (_id, _title, original) => {
            const result = openWorkbook(saveWorkbook(original));
            expect(result).toEqual({ ok: true, value: original, diagnostics: [] });
            // Saving again gives the very same text
            if (result.ok) expect(saveWorkbook(result.value)).toBe(saveWorkbook(original));
        },
    );

    it('writes keys in a stable order, whatever order the object was built in', () => {
        const reordered = Object.fromEntries(Object.entries(workbook).reverse()) as Workbook;
        expect(saveWorkbook(reordered)).toBe(saveWorkbook(workbook));
        expect(saveWorkbook(workbook).startsWith('{\n  "dashboards"')).toBe(true);
        expect(saveWorkbook(workbook).endsWith('}\n')).toBe(true);
    });

    it('opens a file with a byte order mark', () => {
        expect(openOk('\uFEFF' + saveWorkbook(workbook))).toEqual(workbook);
    });
});

describe('open: files it refuses', () => {
    it('a corrupt file', () => {
        expect(openError('{"version": 1, "sheets": [')).toMatch(/isn't valid JSON/);
        expect(openError('')).toMatch(/isn't valid JSON/);
        expect(openError('PK\u0003\u0004 not json')).toMatch(/isn't valid JSON/);
    });

    it('JSON that is not a workbook', () => {
        expect(openError('[]')).toMatch('JSON object');
        expect(openError('"hello"')).toMatch('JSON object');
        expect(openError('{"version": "one"}')).toMatch('not a valid workbook version');
    });

    it('a file that does not match the spec, saying where', () => {
        const raw = JSON.parse(saveWorkbook(workbook));
        raw.sheets[0].rows[0].aggregation = 'total';
        expect(openError(JSON.stringify(raw))).toMatch(/sheets\.0\.rows\.0\.aggregation/);
    });

    it('unknown keys, so crafted extras fail loudly', () => {
        const raw = JSON.parse(saveWorkbook(workbook));
        raw.sheets[0].rawSql = 'SELECT 1';
        expect(openError(JSON.stringify(raw))).toMatch(/doesn't match the spec/);
    });

    it('a file from a newer version', () => {
        const raw = { ...JSON.parse(saveWorkbook(workbook)), version: 2 };
        expect(openError(JSON.stringify(raw))).toMatch(/newer version.*file version 2/);
    });
});

describe('open: older versions', () => {
    // Pretend v0 files kept the shelves under `shelves` and had no version field. The same
    // stand-in migration as src/spec/migrate.test.ts, since 1 is the only real version.
    const v0ToV1: Migration = {
        from: 0,
        to: 1,
        up(raw) {
            const old = raw as { sheets: { shelves: { rows: unknown; columns: unknown } }[] };
            return {
                ...old,
                version: 1,
                sheets: old.sheets.map(({ shelves, ...sheet }) => ({ ...sheet, ...shelves })),
            };
        },
    };

    function v0Text(): string {
        const rest = JSON.parse(saveWorkbook(workbook));
        delete rest.version;
        return JSON.stringify({
            ...rest,
            sheets: rest.sheets.map(
                ({ rows, columns, ...sheet }: { rows: unknown; columns: unknown }) => ({
                    ...sheet,
                    shelves: { rows, columns },
                }),
            ),
        });
    }

    it('runs the migration and opens an old file as the current spec', () => {
        expect(openOk(v0Text(), [v0ToV1])).toEqual(workbook);
    });

    it('refuses an old file when no migration covers it', () => {
        expect(openError(v0Text())).toMatch('No migration from version 0');
    });

    it('reports a migration that crashes on a malformed old file instead of throwing', () => {
        expect(openError('{"sheets": 5}', [v0ToV1])).toMatch(/map is not a function/);
    });
});

describe('open: files with problems the schema allows', () => {
    it('opens them and returns what validate() found', () => {
        const raw = JSON.parse(saveWorkbook(workbook));
        raw.sheets[0].rows[0].field = 'no_such_field';
        const result = openWorkbook(JSON.stringify(raw));
        expect(result.ok).toBe(true);
        expect(result.diagnostics.length).toBeGreaterThan(0);
        expect(result.diagnostics[0]).toMatchObject({ severity: 'error' });
        expect(result.diagnostics[0].path.slice(0, 2)).toEqual(['sheets', 0]);
    });
});
