// Viewer links (architecture.md §12 Q3). There is no server in v1, so a link carries
// where the workbook is, never the workbook's data:
//
//   ?wb=<url>       a .dmwx on any static host, same origin or served with CORS
//   #spec=<text>    the workbook spec itself, deflated, only for the built-in sample data
//
// The spec rides in the hash, so it never reaches a server log.
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { Workbook } from '../spec/index.ts';
import { openWorkbook, saveWorkbook, type Result } from '../workbook/index.ts';

export const WORKBOOK_PARAM = 'wb';
export const SPEC_PREFIX = '#spec=';

// A #spec= link longer than this is no link someone pastes. Checked before decoding.
export const MAX_SPEC_TEXT = 256 * 1024;
// What a #spec= may inflate to. inflateSync writes into a buffer of this size and never
// grows it, so a hash that deflates a lot of nothing can't take the tab down.
export const MAX_SPEC_BYTES = 4 * 1024 * 1024;

export type ViewerSource = { kind: 'url'; url: string } | { kind: 'spec'; text: string };

// The viewer source a page address asks for, or null for the editor
export function readViewerSource(location: Pick<Location, 'search' | 'hash'>): ViewerSource | null {
    const url = new URLSearchParams(location.search).get(WORKBOOK_PARAM);
    if (url) return { kind: 'url', url };
    if (location.hash.startsWith(SPEC_PREFIX)) {
        return { kind: 'spec', text: location.hash.slice(SPEC_PREFIX.length) };
    }
    return null;
}

// The page address without query or hash: where the app itself lives
function appBase(page: string): string {
    const url = new URL(page);
    url.search = '';
    url.hash = '';
    return url.toString();
}

// The viewer link for a hosted .dmwx
export function workbookLink(page: string, workbookUrl: string): string {
    const link = new URL(appBase(page));
    link.searchParams.set(WORKBOOK_PARAM, workbookUrl);
    return link.toString();
}

// Only http(s) .dmwx URLs, made absolute against the page. Anything else (javascript:,
// data:, file:) is refused, so a crafted link can't point fetch somewhere odd.
export function resolveWorkbookUrl(url: string, page: string): string | null {
    let resolved: URL;
    try {
        resolved = new URL(url.trim(), page);
    } catch {
        return null;
    }
    return resolved.protocol === 'https:' || resolved.protocol === 'http:'
        ? resolved.toString()
        : null;
}

function toBase64Url(bytes: Uint8Array): string {
    let binary = '';
    // In chunks: String.fromCharCode takes a limited number of arguments
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

// Workbook -> the text after #spec=
export function encodeSpec(workbook: Workbook): string {
    return toBase64Url(deflateSync(strToU8(saveWorkbook(workbook)), { level: 9 }));
}

// The text after #spec= -> the workbook, through the same migrate + validate as a .dmw
export function decodeSpec(text: string): Result<Workbook> {
    const fail = (message: string): Result<Workbook> => ({
        ok: false,
        diagnostics: [{ severity: 'error', message, path: [] }],
    });
    if (text.length > MAX_SPEC_TEXT) return fail('This link is too long to be a workbook link');

    let json: string;
    try {
        // decodeURIComponent: some apps escape characters when they pass a link on
        const deflated = fromBase64Url(decodeURIComponent(text));
        const out = inflateSync(deflated, { out: new Uint8Array(MAX_SPEC_BYTES) });
        // A full buffer means the spec went on past it
        if (out.length >= MAX_SPEC_BYTES) return fail('The workbook in this link is too large');
        json = strFromU8(out);
    } catch {
        return fail('This link is damaged: the workbook in it can’t be read');
    }
    return openWorkbook(json);
}

// The #spec= link for a sample-data workbook
export function specLink(page: string, workbook: Workbook): string {
    return `${appBase(page)}${SPEC_PREFIX}${encodeSpec(workbook)}`;
}
