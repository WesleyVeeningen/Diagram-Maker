// @vitest-environment node
// The golden exporter (scripts/golden): same input gives the same bytes, and the check
// notices a stale, missing or leftover file. `pnpm golden:check` runs the same check on the
// committed fixtures in CI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { toCanonical } from '../../../scripts/golden/canonical.ts';
import { GENERATED_FOLDERS } from '../../../scripts/golden/io.ts';
import { build, diff, write } from '../../../scripts/golden/run.ts';

describe('toCanonical', () => {
    it('sorts keys at every level, indents with two spaces and ends with a newline', () => {
        expect(toCanonical({ b: [{ z: 1, a: 2 }], a: null })).toBe(
            '{\n  "a": null,\n  "b": [\n    {\n      "a": 2,\n      "z": 1\n    }\n  ]\n}\n',
        );
    });

    it('writes index-like keys first, in numeric order, like saveWorkbook', () => {
        expect(toCanonical({ b: 1, 10: 1, 2: 1, a: 1 })).toBe(
            '{\n  "2": 1,\n  "10": 1,\n  "a": 1,\n  "b": 1\n}\n',
        );
    });

    it('refuses what depends on the machine or is not JSON', () => {
        expect(() => toCanonical({ n: NaN })).toThrow(/finite/);
        expect(() => toCanonical({ n: Infinity })).toThrow(/finite/);
        expect(() => toCanonical([undefined])).toThrow(/undefined/);
        expect(() => toCanonical({ m: new Map() })).toThrow(/Map/);
        expect(() => toCanonical({ f: () => 1 })).toThrow(/function/);
    });

    it('drops keys that hold undefined, like JSON.stringify', () => {
        expect(toCanonical({ a: undefined, b: 1 })).toBe('{\n  "b": 1\n}\n');
    });
});

describe('the exporter', () => {
    const folders: string[] = [];
    afterAll(() => folders.forEach((f) => fs.rmSync(f, { recursive: true, force: true })));
    const tmp = () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-'));
        folders.push(folder);
        return folder;
    };

    // Two builds, one process: the second must not depend on what the first left behind
    it('writes the same bytes every time, and every folder of the corpus', async () => {
        const first = await build();
        const second = await build();
        expect([...second.map.keys()]).toEqual([...first.map.keys()]);
        for (const [file, content] of first.map) {
            expect(
                Buffer.compare(Buffer.from(content), Buffer.from(second.map.get(file)!)),
                file,
            ).toBe(0);
        }
        for (const folder of GENERATED_FOLDERS) {
            const prefix = `${folder}/`;
            expect(
                [...first.map.keys()].some((file) => file.startsWith(prefix)),
                folder,
            ).toBe(true);
        }
    }, 120_000);

    it('has nothing in a golden that depends on the clock, the locale or the machine', async () => {
        const files = await build();
        const home = os.homedir();
        for (const [file, content] of files.map) {
            if (typeof content !== 'string') continue;
            expect(content.includes(home), `${file} has a home folder in it`).toBe(false);
            expect(
                content.includes('/Users/') || content.includes('C:\\\\'),
                `${file} has a path`,
            ).toBe(false);
        }
    }, 120_000);

    it('fails the check when a committed golden is stale, missing or no longer written', async () => {
        const root = tmp();
        const files = await build();
        write(files, root);
        expect(diff(files, root)).toEqual([]);

        // Stale: someone changed the code and not the golden
        const calc = path.join(root, 'golden/calc/operators.json');
        fs.writeFileSync(
            calc,
            fs.readFileSync(calc, 'utf8').replace('"(* 1 2)"', '"(* 2 1)"') + ' ',
        );
        // Missing
        fs.rmSync(path.join(root, 'golden/format/compact.json'));
        // Leftover: a golden the exporter does not write any more
        fs.writeFileSync(path.join(root, 'golden/numeric/old.json'), '{}\n');

        expect(diff(files, root).sort()).toEqual([
            'leftover:  fixtures/golden/numeric/old.json',
            'missing:   fixtures/golden/format/compact.json',
            'stale:     fixtures/golden/calc/operators.json',
        ]);

        // Writing again puts everything back, and removes the leftover
        write(files, root);
        expect(diff(files, root)).toEqual([]);
    }, 120_000);

    it('leaves fixtures/compat/mac alone', async () => {
        const root = tmp();
        fs.mkdirSync(path.join(root, 'compat/mac'), { recursive: true });
        fs.writeFileSync(path.join(root, 'compat/mac/saved-by-the-mac.dmw'), '{}');
        const files = await build();
        write(files, root);
        expect(fs.existsSync(path.join(root, 'compat/mac/saved-by-the-mac.dmw'))).toBe(true);
        expect(diff(files, root)).toEqual([]);
    }, 120_000);
});
