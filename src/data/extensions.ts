// DuckDB's Parquet and JSON readers are extensions: separate .wasm files DuckDB downloads
// the first time they're loaded. We serve them ourselves (#51), so the app works offline
// and never asks extensions.duckdb.org for code. scripts/fetch-duckdb-extensions.mjs puts
// them in public/duckdb-extensions/, checked against the hashes below; Vite then copies
// them into the build.
//
// DuckDB asks for {repository}/{version}/{platform}/{name}.duckdb_extension.wasm. An
// extension only loads in the exact DuckDB version it was built for, so bumping
// @duckdb/duckdb-wasm means new files and new hashes here (extensions.test.ts fails until
// they match).

// The @duckdb/duckdb-wasm package these files are for, and the DuckDB version inside it
export const DUCKDB_WASM_VERSION = '1.33.1-dev57.0';
export const DUCKDB_VERSION = 'v1.5.4';

// Where the files live, under public/ in the repo and at the site root in the build
export const EXTENSION_FOLDER = 'duckdb-extensions';

// The extensions we load at startup
export const EXTENSIONS = ['parquet', 'json'] as const;

// One per DuckDB build the app can start: mvp everywhere, eh where the browser has
// WebAssembly exceptions (src/data/browserEngine.ts)
export const PLATFORMS = ['wasm_mvp', 'wasm_eh'] as const;

export type ExtensionName = (typeof EXTENSIONS)[number];
export type Platform = (typeof PLATFORMS)[number];

// SHA-256 of each file as extensions.duckdb.org serves it for DUCKDB_VERSION
export const EXTENSION_SHA256: Record<`${Platform}/${ExtensionName}`, string> = {
    'wasm_mvp/parquet': 'b64c255a7f7d06cc234535b2f0ecab345fda91bffff5509d3179004bc13aa19a',
    'wasm_mvp/json': '15a89d3fd0fa3449c0d8981e6cb1ca6be8df4bcaf0dfdd6660c17bcc3bdf0af8',
    'wasm_eh/parquet': '4845705bbd69fc9ad52878d96a505c73cae4a6c509822079cc2413e5eb437f95',
    'wasm_eh/json': '993b19f7929cc305b2529c548f2842e8e7a5b112d1c88f31c84798b51901ca16',
};

// Where DuckDB's own site has them, for the fetch script only. The app never uses it.
export const UPSTREAM_REPOSITORY = 'https://extensions.duckdb.org';

// A file's path inside the repository, the way DuckDB builds it
export function extensionPath(platform: Platform, name: ExtensionName): string {
    return `${DUCKDB_VERSION}/${platform}/${name}.duckdb_extension.wasm`;
}

// Every file we ship, with its expected hash
export function extensionFiles(): { path: string; sha256: string }[] {
    return PLATFORMS.flatMap((platform) =>
        EXTENSIONS.map((name) => ({
            path: extensionPath(platform, name),
            sha256: EXTENSION_SHA256[`${platform}/${name}`],
        })),
    );
}
