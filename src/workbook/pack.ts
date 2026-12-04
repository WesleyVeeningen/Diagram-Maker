// The packaged workbook (.dmwx): a zip with the spec and a Parquet copy of each embedded
// data source, so it opens anywhere without the original files. The same idea as a
// packaged workbook next to a plain one (docs/recon/dashboards-sharing.md §4.1).
//
//   manifest.json          what's inside (see manifestSchema)
//   workbook.json          the spec, exactly as saveWorkbook writes a .dmw
//   data/<id>.parquet      one per embedded data source
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import * as z from 'zod';
import type { Diagnostic, Id, Workbook } from '../spec/index.ts';
import { errorMessage, fail, openWorkbook, type OpenOptions, type Result } from './open.ts';
import { saveWorkbook } from './save.ts';

export const MANIFEST_PATH = 'manifest.json';
export const WORKBOOK_PATH = 'workbook.json';
export const PACKAGE_FORMAT = 'diagram-maker-packaged-workbook';
// Version of the zip layout. The spec inside has its own version and migrations.
export const PACKAGE_VERSION = 1;

const manifestSchema = z.strictObject({
    format: z.literal(PACKAGE_FORMAT),
    packageVersion: z.number().int().positive(),
    specVersion: z.number().int().nonnegative(),
    data: z.array(
        z.strictObject({
            dataSourceId: z.string().min(1),
            path: z.string().regex(/^data\/[^/]+\.parquet$/),
            byteLength: z.number().int().nonnegative(),
        }),
    ),
});
export type Manifest = z.infer<typeof manifestSchema>;

// Gets the Parquet bytes of one loaded data source. In the app this is exportParquet from
// src/data, bound to the engine; it's a parameter so this module doesn't need DuckDB.
export type ExportData = (dataSourceId: Id) => Promise<Uint8Array>;

// Caps on what unpacking may inflate. A .dmwx can come from any URL (the viewer, #30), and a
// zip's headers can promise far more than its few bytes on disk: a zip bomb.
export interface UnpackLimits {
    // Entries in the zip, counted before any is inflated, ours or not
    maxEntries: number;
    // The sum of the sizes the zip says its entries unpack to, for the entries we read
    maxTotalBytes: number;
}

export const UNPACK_LIMITS: UnpackLimits = {
    maxEntries: 1000,
    maxTotalBytes: 512 * 1024 * 1024,
};

export interface UnpackOptions extends OpenOptions {
    // Only lowered by tests; the defaults are UNPACK_LIMITS
    limits?: Partial<UnpackLimits>;
}

// Thrown from inside unzipSync's filter to stop it before the next entry is inflated
class LimitError extends Error {}

function sizeText(bytes: number): string {
    const mb = 1024 * 1024;
    return bytes >= mb ? `${Math.round(bytes / mb)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

export interface Unpacked {
    workbook: Workbook;
    // Parquet bytes per data source id, for every embedded source that was in the zip
    data: Record<Id, Uint8Array>;
}

// Fixed timestamp on every entry, so packing the same workbook twice gives the same bytes
const ENTRY_TIME = new Date('2000-01-01T00:00:00Z');

// Data sources whose data travels inside the package: files the user loaded and marked
// as embedded. Server connections are looked up again when the workbook opens.
function embeddedSources(workbook: Workbook) {
    return workbook.dataSources.filter(
        (dataSource) => dataSource.connection.kind === 'file' && dataSource.connection.embedded,
    );
}

// Ids can be any string, so encode them before they become a file name in the zip
function dataPath(dataSourceId: Id): string {
    return `data/${encodeURIComponent(dataSourceId)}.parquet`;
}

// Workbook + a way to export each data source -> .dmwx bytes
export async function packWorkbook(
    workbook: Workbook,
    exportData: ExportData,
): Promise<Uint8Array> {
    // Export every embedded data source (each one is a DuckDB query, so run them together)
    const sources = embeddedSources(workbook);
    const exported = await Promise.all(sources.map((dataSource) => exportData(dataSource.id)));

    const manifest: Manifest = {
        format: PACKAGE_FORMAT,
        packageVersion: PACKAGE_VERSION,
        specVersion: workbook.version,
        data: sources.map((dataSource, i) => ({
            dataSourceId: dataSource.id,
            path: dataPath(dataSource.id),
            byteLength: exported[i].byteLength,
        })),
    };

    // JSON gets deflated. Parquet is already compressed, so it's stored as is.
    const files: Zippable = {
        [MANIFEST_PATH]: strToU8(JSON.stringify(manifest, null, 2) + '\n'),
        [WORKBOOK_PATH]: strToU8(saveWorkbook(workbook)),
    };
    manifest.data.forEach((entry, i) => {
        files[entry.path] = [exported[i], { level: 0 }];
    });

    return zipSync(files, { level: 6, mtime: ENTRY_TIME });
}

// .dmwx bytes -> the workbook and its data, or why it can't be opened. Missing data for an
// embedded source is a warning: the workbook still opens and that source needs reloading.
export function unpackWorkbook(bytes: Uint8Array, options: UnpackOptions = {}): Result<Unpacked> {
    const limits = { ...UNPACK_LIMITS, ...options.limits };
    if (bytes.byteLength > limits.maxTotalBytes) {
        return fail(
            `This packaged workbook is too large to open: it is over ${sizeText(limits.maxTotalBytes)}`,
        );
    }

    // Unzip only the entries we know about, so stray files in a crafted zip are never inflated.
    // The filter runs for every entry before that entry is inflated, with the size the zip
    // claims for it. fflate inflates into a buffer of exactly that size and never grows it, so
    // capping the claimed sizes caps the memory, even when the claim is a lie.
    let entries: Record<string, Uint8Array>;
    let seen = 0;
    let total = 0;
    try {
        entries = unzipSync(bytes, {
            filter: (file) => {
                seen++;
                if (seen > limits.maxEntries) {
                    throw new LimitError(
                        `This packaged workbook has too many files to open (more than ${limits.maxEntries})`,
                    );
                }
                const wanted =
                    file.name === MANIFEST_PATH ||
                    file.name === WORKBOOK_PATH ||
                    /^data\/[^/]+\.parquet$/.test(file.name);
                if (!wanted) return false;
                total += file.originalSize;
                if (total > limits.maxTotalBytes) {
                    throw new LimitError(
                        `This packaged workbook is too large to open: it unpacks to more than ${sizeText(limits.maxTotalBytes)}`,
                    );
                }
                return true;
            },
        });
    } catch (error) {
        if (error instanceof LimitError) return fail(error.message);
        return fail(
            `This file isn't a packaged workbook: it isn't a valid zip (${errorMessage(error)})`,
        );
    }

    // Read and check the manifest
    if (!entries[MANIFEST_PATH]) return fail(`This packaged workbook has no ${MANIFEST_PATH}`);
    let manifest: Manifest;
    try {
        const parsed = manifestSchema.safeParse(JSON.parse(strFromU8(entries[MANIFEST_PATH])));
        if (!parsed.success) {
            return fail(
                `${MANIFEST_PATH} doesn't match the package format: ${parsed.error.issues[0].message}`,
            );
        }
        manifest = parsed.data;
    } catch (error) {
        return fail(`${MANIFEST_PATH} isn't valid JSON (${errorMessage(error)})`);
    }
    if (manifest.packageVersion > PACKAGE_VERSION) {
        return fail(
            `This packaged workbook was made by a newer version (package version ${manifest.packageVersion}, this app reads up to ${PACKAGE_VERSION})`,
        );
    }

    // Open the spec the same way a .dmw is opened, migrations and all
    if (!entries[WORKBOOK_PATH]) return fail(`This packaged workbook has no ${WORKBOOK_PATH}`);
    const opened = openWorkbook(strFromU8(entries[WORKBOOK_PATH]), options);
    if (!opened.ok) return opened;
    const workbook = opened.value;
    const diagnostics: Diagnostic[] = [...opened.diagnostics];

    // Pick up the data of every embedded source
    const data: Record<Id, Uint8Array> = {};
    for (const dataSource of embeddedSources(workbook)) {
        const index = workbook.dataSources.indexOf(dataSource);
        const entry = manifest.data.find((item) => item.dataSourceId === dataSource.id);
        const file = entry && entries[entry.path];
        if (!file) {
            diagnostics.push({
                severity: 'warning',
                message: `The data for "${dataSource.name}" is missing from this package. Load the file again.`,
                path: ['dataSources', index],
            });
            continue;
        }
        if (file.byteLength !== entry.byteLength) {
            diagnostics.push({
                severity: 'warning',
                message: `The data for "${dataSource.name}" is ${file.byteLength} bytes, but the manifest says ${entry.byteLength}. The package may be damaged.`,
                path: ['dataSources', index],
            });
        }
        data[dataSource.id] = file;
    }

    return { ok: true, value: { workbook, data }, diagnostics };
}
