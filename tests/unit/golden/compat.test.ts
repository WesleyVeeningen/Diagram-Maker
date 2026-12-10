// @vitest-environment node
// fixtures/compat: the .dmw and .dmwx each app saved, opened by the other. The web side
// opens what the Mac app wrote in fixtures/compat/mac (it passes while that folder is
// empty), and checks the reader on the files the web wrote.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCompatFile, compatFiles } from '../../../scripts/golden/compatReader.ts';

const compat = path.resolve(import.meta.dirname, '../../../fixtures/compat');

describe('compat/mac: files saved by the Mac app', () => {
    const files = compatFiles(path.join(compat, 'mac'));

    it('is read from the folder (empty is fine)', () => {
        expect(Array.isArray(files)).toBe(true);
    });

    it.each(files.map((file) => [path.basename(file), file] as const))(
        '%s opens, validates and queries',
        async (_name, file) => {
            const report = await checkCompatFile(file);
            expect(report.problems).toEqual([]);
            expect(report.sheets).toBeGreaterThan(0);
        },
        60_000,
    );
});

describe('compat/web: files saved by the web app', () => {
    const files = compatFiles(path.join(compat, 'web'));

    it('has a .dmw and a .dmwx', () => {
        expect(files.map((file) => path.extname(file))).toEqual(['.dmw', '.dmwx']);
    });

    it.each(files.map((file) => [path.basename(file), file] as const))(
        '%s opens, validates and queries',
        async (_name, file) => {
            const report = await checkCompatFile(file);
            expect(report.problems).toEqual([]);
            // Both sheets of the definition-of-done workbook compile and run on the orders data
            expect(report.sheets).toBe(2);
            expect(report.queried).toBe(2);
        },
        60_000,
    );

    it('rejects a file that does not open', async () => {
        const report = await checkCompatFile(path.join(compat, 'mac/README.md'));
        expect(report.problems[0]).toMatch(/does not open/);
    });
});
