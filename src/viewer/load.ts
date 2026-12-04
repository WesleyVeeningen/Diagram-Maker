// Opening what a viewer link points at: fetch the .dmwx (or decode the #spec=), check it
// with the same migrate + validate as the editor, then read its data into DuckDB. Every
// step that reads outside bytes has a cap, because a link can point anywhere.
import { loadDataSource, type QueryEngine } from '../data/index.ts';
import type { DataSource, Diagnostic, Workbook } from '../spec/index.ts';
import { UNPACK_LIMITS, unpackWorkbook } from '../workbook/index.ts';
import { decodeSpec, resolveWorkbookUrl, type ViewerSource } from './link.ts';
import { namesSample, sampleFile } from './sample.ts';

export interface OpenedWorkbook {
    workbook: Workbook;
    // Problems found while opening (validate() errors, data that was missing). The workbook
    // still shows; a sheet that can't be drawn says so in its own tile.
    diagnostics: Diagnostic[];
    // A name for the top bar: the file name for a .dmwx
    title: string;
}

export type OpenResult = { ok: true; value: OpenedWorkbook } | { ok: false; error: string };

export interface OpenDeps {
    engine(): Promise<QueryEngine>;
    fetch?: typeof fetch;
    // The page the link was opened on, to resolve a relative ?wb=
    page: string;
    // A .dmwx may not be larger than this on the wire. Default: the unpack cap.
    maxBytes?: number;
}

export class ViewerError extends Error {}

function megabytes(bytes: number): string {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
}

// The body of a response, refused as soon as it passes `maxBytes`: first by its declared
// length, then while reading, since a server can leave the length out or get it wrong
export async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
    const declared = Number(response.headers.get('content-length'));
    if (declared > maxBytes) {
        throw new ViewerError(`This workbook is too large to open (over ${megabytes(maxBytes)})`);
    }
    if (!response.body) return new Uint8Array(await response.arrayBuffer());

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw new ViewerError(
                `This workbook is too large to open (over ${megabytes(maxBytes)})`,
            );
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

// "https://host/files/Sales%20overview.dmwx" -> "Sales overview"
export function titleFromUrl(url: string): string {
    try {
        const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
        const name = decodeURIComponent(last).replace(/\.dmwx$/i, '');
        return name || 'Shared workbook';
    } catch {
        return 'Shared workbook';
    }
}

async function fetchPackage(url: string, deps: OpenDeps): Promise<Uint8Array> {
    const doFetch = deps.fetch ?? fetch;
    let response: Response;
    try {
        // No cookies: a viewer link reads public files only
        response = await doFetch(url, { credentials: 'omit', mode: 'cors' });
    } catch {
        throw new ViewerError(
            'The workbook could not be downloaded. Check the link, and that its host allows ' +
                'this site to read it (CORS).',
        );
    }
    if (!response.ok) {
        throw new ViewerError(
            `The workbook could not be downloaded: the server said ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
        );
    }
    return readCapped(response, deps.maxBytes ?? UNPACK_LIMITS.maxTotalBytes);
}

// Reads each data source's rows into DuckDB. `existing` keeps the workbook's own fields
// (renames, calcs, types), so the views it builds are the ones the sheets expect.
async function loadData(
    engine: QueryEngine,
    workbook: Workbook,
    files: Map<string, { name: string; bytes: Uint8Array }>,
): Promise<Diagnostic[]> {
    const missing: Diagnostic[] = [];
    for (const [index, dataSource] of workbook.dataSources.entries()) {
        const file = files.get(dataSource.id);
        if (!file) {
            missing.push({
                severity: 'warning',
                message: `The data for "${dataSource.name}" is not in this workbook, so its sheets stay empty.`,
                path: ['dataSources', index],
            });
            continue;
        }
        await loadDataSource(engine, file, dataSource);
    }
    return missing;
}

export async function openViewerWorkbook(
    source: ViewerSource,
    deps: OpenDeps,
): Promise<OpenResult> {
    try {
        if (source.kind === 'url') return { ok: true, value: await openUrl(source.url, deps) };
        return { ok: true, value: await openSpec(source.text, deps) };
    } catch (error) {
        if (error instanceof ViewerError) return { ok: false, error: error.message };
        console.error('Could not open the shared workbook:', error);
        const detail = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `The workbook could not be opened (${detail})` };
    }
}

async function openUrl(url: string, deps: OpenDeps): Promise<OpenedWorkbook> {
    const resolved = resolveWorkbookUrl(url, deps.page);
    if (!resolved) throw new ViewerError('This link doesn’t point at a workbook (http or https)');

    // Start DuckDB while the file downloads
    const engine = deps.engine();
    engine.catch(() => {});
    const bytes = await fetchPackage(resolved, deps);

    const unpacked = unpackWorkbook(bytes);
    if (!unpacked.ok) {
        throw new ViewerError(unpacked.diagnostics[0]?.message ?? 'This workbook can’t be opened');
    }
    const { workbook, data } = unpacked.value;
    const files = new Map(
        Object.entries(data).map(([id, parquet]) => [id, { name: 'data.parquet', bytes: parquet }]),
    );
    const missing = await loadData(await engine, workbook, files);
    return {
        workbook,
        // unpackWorkbook already warns about embedded data that is missing
        diagnostics: [...unpacked.diagnostics, ...missingOnly(missing, unpacked.diagnostics)],
        title: titleFromUrl(resolved),
    };
}

// Missing-data warnings that unpack didn't give already (it covers embedded sources)
function missingOnly(missing: Diagnostic[], known: Diagnostic[]): Diagnostic[] {
    const paths = new Set(known.map((d) => JSON.stringify(d.path)));
    return missing.filter((d) => !paths.has(JSON.stringify(d.path)));
}

async function openSpec(text: string, deps: OpenDeps): Promise<OpenedWorkbook> {
    const decoded = decodeSpec(text);
    if (!decoded.ok) {
        throw new ViewerError(decoded.diagnostics[0]?.message ?? 'This link can’t be opened');
    }
    const workbook = decoded.value;
    const others = workbook.dataSources.filter((d: DataSource) => !namesSample(d));
    if (others.length > 0) {
        throw new ViewerError(
            `A spec link only works for the sample data, and this workbook uses ${others.map((d) => `"${d.name}"`).join(', ')}. Share it as a .dmwx file instead.`,
        );
    }
    const engine = await deps.engine();
    const sample = await sampleFile();
    if (sample instanceof Blob) throw new Error('The sample data should be bytes');
    const files = new Map(workbook.dataSources.map((d) => [d.id, sample]));
    await loadData(engine, workbook, files);
    return {
        workbook,
        diagnostics: decoded.diagnostics,
        title: workbook.dashboards[0]?.name ?? workbook.sheets[0]?.name ?? 'Shared workbook',
    };
}
