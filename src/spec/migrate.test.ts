import { examples } from './examples/index.ts';
import { migrate, MigrationError, migrations, type Migration } from './migrate.ts';
import { storyWorkbook } from './testing.ts';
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

    // Filters and set definitions live in more than one place: on sheets and data sources,
    // and in the state story points keep. A migration's `filter` and `setDefinition` hooks
    // run on every copy, so a shape change can't skip the stories.
    describe('filters and set definitions everywhere in the file', () => {
        // Pretend v0 called a list filter `in` and hand-picked set members `pick`
        const v0ToV1: Migration = {
            from: 0,
            to: 1,
            up: (raw) => ({ ...(raw as object), version: 1 }),
            filter(raw) {
                const filter = raw as { condition: { kind: string } };
                if (filter.condition.kind !== 'in') return filter;
                return { ...filter, condition: { ...filter.condition, kind: 'list' } };
            },
            setDefinition(raw) {
                const definition = raw as { kind: string; values?: unknown[] };
                if (definition.kind !== 'pick') return definition;
                return { kind: 'fixed', members: definition.values };
            },
        };

        function v0File() {
            const raw = JSON.parse(JSON.stringify(storyWorkbook()));
            delete raw.version;
            for (const sheet of raw.sheets) {
                for (const filter of sheet.filters) {
                    if (filter.condition.kind === 'list') filter.condition.kind = 'in';
                }
            }
            const point = raw.stories[0].points[0];
            point.state.filters.sheet1.set[0].condition.kind = 'in';
            const sets = raw.stories[0].points[1].state.sets.orders;
            sets.top_customers = { kind: 'pick', values: sets.top_customers.members };
            return raw;
        }

        it('lifts sheet filters, point filters and point set members', () => {
            const raw = v0File();
            expect(() => migrate(raw, [{ ...v0ToV1, filter: undefined }])).toThrow(
                /stories\.0\.points\.0\.state\.filters\.sheet1\.set\.0\.condition/,
            );
            expect(migrate(raw, [v0ToV1])).toEqual(storyWorkbook());
        });

        it('leaves a file without stories alone', () => {
            const raw = v0File();
            delete raw.stories;
            const lifted = migrate(raw, [v0ToV1]);
            expect('stories' in lifted).toBe(false);
            expect(lifted.sheets).toEqual(storyWorkbook().sheets);
        });
    });
});
