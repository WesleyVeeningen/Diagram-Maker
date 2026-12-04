import { examples } from './examples/index.ts';
import { migrate, MigrationError, migrations, type Migration } from './migrate.ts';
import { CURRENT_VERSION } from './workbook.ts';

const exampleJson = () => JSON.parse(JSON.stringify(examples[0].workbook));

function withoutVersion() {
    const raw = exampleJson();
    delete raw.version;
    return raw;
}

describe('migrate', () => {
    it('opens a current file as is (v1 -> v1)', () => {
        expect(CURRENT_VERSION).toBe(1);
        expect(migrations).toEqual([]);
        expect(migrate(exampleJson())).toEqual(examples[0].workbook);
    });

    it('refuses files from a newer app', () => {
        expect(() => migrate({ ...exampleJson(), version: 2 })).toThrow('newer version');
    });

    it('refuses things that are not workbooks', () => {
        expect(() => migrate(null)).toThrow(MigrationError);
        expect(() => migrate([])).toThrow('JSON object');
        expect(() => migrate({ version: 'one' })).toThrow('not a valid workbook version');
        expect(() => migrate({ version: 1.5 })).toThrow('not a valid workbook version');
    });

    it('says which part of the file is wrong', () => {
        const raw = exampleJson();
        raw.sheets[0].rows[0].aggregation = 'total';
        expect(() => migrate(raw)).toThrow(/sheets\.0\.rows\.0\.aggregation/);
    });

    it('treats a file without a version as version 0, which needs a migration', () => {
        expect(() => migrate(withoutVersion())).toThrow('No migration from version 0');
    });

    // How a real migration plugs in. Pretend v0 files stored shelves as `shelves.rows` /
    // `shelves.columns` and had no version field.
    describe('a v0 -> v1 migration', () => {
        const v0ToV1: Migration = {
            from: 0,
            to: 1,
            up(raw) {
                const old = raw as {
                    sheets: { shelves: { rows: unknown[]; columns: unknown[] } }[];
                };
                return {
                    ...old,
                    version: 1,
                    sheets: old.sheets.map(({ shelves, ...sheet }) => ({
                        ...sheet,
                        rows: shelves.rows,
                        columns: shelves.columns,
                    })),
                };
            },
        };

        function v0File() {
            const current = withoutVersion();
            return {
                ...current,
                sheets: current.sheets.map(
                    ({ rows, columns, ...sheet }: { rows: unknown[]; columns: unknown[] }) => ({
                        ...sheet,
                        shelves: { rows, columns },
                    }),
                ),
            };
        }

        it('lifts an old file to the current version', () => {
            expect(migrate(v0File(), [v0ToV1])).toEqual(examples[0].workbook);
        });

        it('refuses a migration that skips a version', () => {
            expect(() => migrate(v0File(), [{ ...v0ToV1, to: 2 }])).toThrow('must go to 1');
        });

        it('still checks the result against the schema', () => {
            const broken: Migration = {
                ...v0ToV1,
                up: (raw) => ({ ...(raw as object), version: 1 }),
            };
            expect(() => migrate(v0File(), [broken])).toThrow("doesn't match the spec");
        });
    });
});
