// Puts DuckDB's Parquet and JSON extensions in public/duckdb-extensions/ (#51), so the app
// serves them itself instead of DuckDB fetching them from extensions.duckdb.org at runtime.
// Runs after `pnpm install`. Files already there with the right hash are kept, so it only
// needs the network once per DuckDB version. Every download is checked against the SHA-256
// pinned in src/data/extensions.ts.
//
//   node scripts/fetch-duckdb-extensions.mjs           download what's missing
//   node scripts/fetch-duckdb-extensions.mjs --check   only check, never download
//
// Node 23.6+ reads the .ts import below directly.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    DUCKDB_VERSION,
    EXTENSION_FOLDER,
    extensionFiles,
    UPSTREAM_REPOSITORY,
} from '../src/data/extensions.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = path.join(root, 'public', EXTENSION_FOLDER);
const checkOnly = process.argv.includes('--check');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function hashOf(file) {
    try {
        return sha256(await readFile(file));
    } catch {
        return null;
    }
}

const missing = [];
let downloaded = 0;
for (const file of extensionFiles()) {
    const target = path.join(folder, file.path);
    if ((await hashOf(target)) === file.sha256) continue;
    if (checkOnly) {
        missing.push(file.path);
        continue;
    }
    const url = `${UPSTREAM_REPOSITORY}/${file.path}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const hash = sha256(bytes);
    if (hash !== file.sha256) {
        throw new Error(
            `${url} has SHA-256 ${hash}, expected ${file.sha256}. ` +
                'If @duckdb/duckdb-wasm was bumped, update src/data/extensions.ts.',
        );
    }
    // Write next to it and rename, so an interrupted download never leaves half a file
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(`${target}.part`, bytes);
    await rename(`${target}.part`, target);
    downloaded++;
}

if (missing.length > 0) {
    console.error(
        `DuckDB extensions missing or changed in public/${EXTENSION_FOLDER}: ${missing.join(', ')}.\n` +
            'Run: node scripts/fetch-duckdb-extensions.mjs',
    );
    process.exit(1);
}

// Files for other DuckDB versions would only make the build bigger
if (!checkOnly) {
    for (const entry of await readdir(folder)) {
        if (entry !== DUCKDB_VERSION) await rm(path.join(folder, entry), { recursive: true });
    }
}

console.log(
    `DuckDB ${DUCKDB_VERSION} extensions ready in public/${EXTENSION_FOLDER}` +
        (downloaded > 0 ? ` (downloaded ${downloaded})` : ''),
);
