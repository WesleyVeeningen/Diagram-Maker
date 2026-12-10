// `pnpm golden` writes fixtures/spec, fixtures/golden and fixtures/compat/web.
// `pnpm golden:check` builds the same files in memory and fails when the disk differs.
// Both run on Node directly (it strips the types), so nothing here needs a build step.
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Files, GENERATED_FOLDERS } from './io.ts';
import { writeCalc } from './calc.ts';
import { writeCompat } from './compat.ts';
import { writeFormat } from './format.ts';
import { writeModel } from './model.ts';
import { writeNumeric } from './numeric.ts';
import { writePipeline } from './pipeline.ts';
import { writeSpec } from './spec.ts';

export const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures');

export async function build(): Promise<Files> {
    const files = new Files();
    writeSpec(files);
    writeCalc(files);
    await writePipeline(files);
    writeFormat(files);
    writeNumeric(files);
    writeModel(files);
    await writeCompat(files);
    return files;
}

function listFiles(folder: string): string[] {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(folder, entry.name);
        return entry.isDirectory() ? listFiles(full) : [full];
    });
}

const same = (a: string | Uint8Array, b: Buffer) => Buffer.compare(Buffer.from(a), b) === 0;

// What differs between the generated files and the disk, as readable lines
export function diff(files: Files, fixtures = FIXTURES): string[] {
    const problems: string[] = [];
    for (const [file, content] of files.map) {
        const full = path.join(fixtures, file);
        if (!fs.existsSync(full)) problems.push(`missing:   fixtures/${file}`);
        else if (!same(content, fs.readFileSync(full)))
            problems.push(`stale:     fixtures/${file}`);
    }
    for (const folder of GENERATED_FOLDERS) {
        for (const full of listFiles(path.join(fixtures, folder))) {
            const file = path.relative(fixtures, full).split(path.sep).join('/');
            if (!files.map.has(file)) problems.push(`leftover:  fixtures/${file}`);
        }
    }
    return problems;
}

export function write(files: Files, fixtures = FIXTURES) {
    // Start from empty folders, so a golden that is no longer generated is removed
    for (const folder of GENERATED_FOLDERS) {
        fs.rmSync(path.join(fixtures, folder), { recursive: true, force: true });
    }
    for (const [file, content] of files.map) {
        const full = path.join(fixtures, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
}

if (process.argv[1] === import.meta.filename) {
    const check = process.argv.includes('--check');
    const files = await build();
    if (check) {
        const problems = diff(files);
        if (problems.length > 0) {
            console.error(problems.join('\n'));
            console.error(
                `\n${problems.length} golden file(s) out of date. Run \`pnpm golden\` and commit the result.`,
            );
            process.exit(1);
        }
        console.log(`${files.map.size} golden files up to date.`);
    } else {
        write(files);
        console.log(`Wrote ${files.map.size} files under fixtures/.`);
    }
}
