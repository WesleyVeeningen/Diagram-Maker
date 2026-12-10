// @vitest-environment node
// fixtures/spec: the web side of the shared corpus (architecture.md §5.3). The Mac app runs
// the same files through its own reader and writer.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runHelperScript, helperScripts } from '../../../scripts/golden/helperScripts.ts';
import { validate } from '../../../src/spec/index.ts';
import * as spec from '../../../src/spec/index.ts';
import { openWorkbook, saveWorkbook } from '../../../src/workbook/index.ts';

const root = path.resolve(import.meta.dirname, '../../../fixtures/spec');
const files = (folder: string, ext: string) =>
    fs
        .readdirSync(path.join(root, folder))
        .filter((name) => name.endsWith(ext) && !name.endsWith(`.input${ext}`))
        .map((name) => [name, fs.readFileSync(path.join(root, folder, name), 'utf8')] as const);
const json = (folder: string, name: string) =>
    JSON.parse(fs.readFileSync(path.join(root, folder, name), 'utf8'));

describe('spec/valid', () => {
    it.each(files('valid', '.dmw'))('%s: open, save, the same bytes', (_name, text) => {
        const opened = openWorkbook(text);
        expect(opened.ok).toBe(true);
        if (!opened.ok) return;
        expect(opened.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
        expect(saveWorkbook(opened.value)).toBe(text);
    });
});

describe('spec/canonical', () => {
    it.each(files('canonical', '.dmw'))(
        '%s: the input opens and saves as this text',
        (name, text) => {
            const input = fs.readFileSync(
                path.join(root, 'canonical', name.replace(/\.dmw$/, '.input.dmw')),
                'utf8',
            );
            expect(input).not.toBe(text);
            const opened = openWorkbook(input);
            expect(opened.ok).toBe(true);
            if (opened.ok) expect(saveWorkbook(opened.value)).toBe(text);
            // And the canonical text is a fixed point
            const again = openWorkbook(text);
            if (again.ok) expect(saveWorkbook(again.value)).toBe(text);
        },
    );

    it('writes -0 as 0 and keeps 1e21 and 2^53 as JavaScript writes them', () => {
        const edge = fs.readFileSync(path.join(root, 'valid/edge-canonical.dmw'), 'utf8');
        expect(edge).toContain('1e+21');
        expect(edge).toContain('1e-7');
        expect(edge).toContain('9007199254740992');
        expect(edge).not.toContain('-0,');
    });

    it('keeps é and e + combining accent as two different ids', () => {
        const opened = openWorkbook(
            fs.readFileSync(path.join(root, 'valid/edge-canonical.dmw'), 'utf8'),
        );
        if (!opened.ok) throw new Error('does not open');
        const ids = opened.value.dataSources[0].fields.map((field) => field.id);
        expect(ids).toContain('caf\u00e9');
        expect(ids).toContain('cafe\u0301');
    });
});

describe('spec/invalid', () => {
    it.each(files('invalid', '.dmw'))('%s: does not open', (name, text) => {
        const opened = openWorkbook(text);
        expect(opened.ok).toBe(false);
        const expected = json('invalid', name.replace(/\.dmw$/, '.json'));
        expect(expected.reason).toBeTruthy();
        if (!opened.ok)
            expect(opened.diagnostics.map((d) => d.message)).toEqual(expected.webMessages);
    });
});

describe('spec/diagnostics', () => {
    it.each(files('diagnostics', '.dmw'))(
        '%s: opens with the recorded diagnostics',
        (name, text) => {
            const opened = openWorkbook(text);
            expect(opened.ok).toBe(true);
            if (!opened.ok) return;
            const expected = json('diagnostics', name.replace(/\.dmw$/, '.json'));
            expect(validate(opened.value)).toEqual(expected.diagnostics);
            expect(opened.diagnostics).toEqual(expected.diagnostics);
        },
    );
});

describe('spec/helpers', () => {
    // The scripts are written in the exporter. This replays the JSON on disk, which is what
    // the Mac app does, so a script that no longer matches its file fails here.
    it.each(helperScripts.map((script) => [script.name, script] as const))(
        '%s: replaying the file gives the recorded workbooks',
        (name) => {
            const recorded = json('helpers', `${name}.json`);
            let workbook = recorded.start;
            for (const step of recorded.steps) {
                const helper = (spec as Record<string, unknown>)[step.call] as (
                    ...args: unknown[]
                ) => unknown;
                try {
                    workbook = JSON.parse(JSON.stringify(helper(workbook, ...step.args)));
                    expect(step.error, `${step.call} should have thrown`).toBeUndefined();
                } catch (error) {
                    if (step.error === undefined) throw error;
                    expect((error as Error).message).toBe(step.error);
                }
                expect(workbook).toEqual(step.workbook);
            }
            expect(runHelperScript(helperScripts.find((s) => s.name === name)!)).toEqual(recorded);
        },
    );

    it('has no migrations to record while version 1 is the only one', () => {
        expect(spec.migrations).toEqual([]);
    });
});
