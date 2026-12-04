import { deflateSync, strToU8 } from 'fflate';
import { examples } from '../spec/index.ts';
import {
    decodeSpec,
    encodeSpec,
    MAX_SPEC_BYTES,
    MAX_SPEC_TEXT,
    readViewerSource,
    resolveWorkbookUrl,
    specLink,
    workbookLink,
} from './link.ts';

const workbook = examples[examples.length - 1].workbook;
const page = 'https://maker.example/app/?wb=old#spec=old';

const toBase64Url = (bytes: Uint8Array) =>
    Buffer.from(bytes)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

describe('readViewerSource', () => {
    it('reads ?wb= and #spec=, and nothing for the editor', () => {
        expect(readViewerSource({ search: '?wb=https%3A%2F%2Fh%2Fa.dmwx', hash: '' })).toEqual({
            kind: 'url',
            url: 'https://h/a.dmwx',
        });
        expect(readViewerSource({ search: '', hash: '#spec=abc' })).toEqual({
            kind: 'spec',
            text: 'abc',
        });
        expect(readViewerSource({ search: '', hash: '' })).toBeNull();
        expect(readViewerSource({ search: '?other=1', hash: '#x' })).toBeNull();
    });
});

describe('links', () => {
    it('builds a ?wb= link on the app address, dropping old query and hash', () => {
        const link = workbookLink(page, 'https://files.example/Sales overview.dmwx');
        expect(link).toBe(
            'https://maker.example/app/?wb=https%3A%2F%2Ffiles.example%2FSales+overview.dmwx',
        );
        expect(readViewerSource(new URL(link))).toEqual({
            kind: 'url',
            url: 'https://files.example/Sales overview.dmwx',
        });
    });

    it('only resolves http(s) workbook URLs, relative ones against the page', () => {
        expect(resolveWorkbookUrl('files/a.dmwx', page)).toBe(
            'https://maker.example/app/files/a.dmwx',
        );
        expect(resolveWorkbookUrl(' http://h/a.dmwx ', page)).toBe('http://h/a.dmwx');
        expect(resolveWorkbookUrl('javascript:alert(1)', page)).toBeNull();
        expect(resolveWorkbookUrl('data:application/zip;base64,AAAA', page)).toBeNull();
        expect(resolveWorkbookUrl('file:///etc/passwd', page)).toBeNull();
        expect(resolveWorkbookUrl('http://[bad', page)).toBeNull();
    });
});

describe('#spec= links', () => {
    it('round-trip a workbook through migrate + validate', () => {
        const link = specLink(page, workbook);
        expect(link.startsWith('https://maker.example/app/#spec=')).toBe(true);
        const source = readViewerSource(new URL(link));
        expect(source?.kind).toBe('spec');
        const decoded = decodeSpec(source!.kind === 'spec' ? source!.text : '');
        expect(decoded.ok && decoded.value).toEqual(workbook);
    });

    it('stay URL-safe and short', () => {
        const text = encodeSpec(workbook);
        expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(text.length).toBeLessThan(8000);
    });

    it('survive being percent-encoded on the way', () => {
        const decoded = decodeSpec(encodeURIComponent(encodeSpec(workbook)));
        expect(decoded.ok).toBe(true);
    });

    it('refuse damaged text with a clear message', () => {
        const decoded = decodeSpec('not-a-workbook');
        expect(decoded.ok).toBe(false);
        expect(decoded.diagnostics[0].message).toMatch(/damaged/);
        const cut = encodeSpec(workbook).slice(0, 40);
        expect(decodeSpec(cut).diagnostics[0].message).toMatch(/damaged/);
    });

    it('refuse a spec the schema refuses', () => {
        const decoded = decodeSpec(toBase64Url(deflateSync(strToU8('{"version":1}'))));
        expect(decoded.ok).toBe(false);
    });

    it('refuse a deflate bomb in the hash before it fills memory', () => {
        // 64 MB of spaces deflates to a few dozen kilobytes
        const bomb = toBase64Url(deflateSync(new Uint8Array(64 * 1024 * 1024).fill(32)));
        expect(bomb.length).toBeLessThan(MAX_SPEC_TEXT);
        const decoded = decodeSpec(bomb);
        expect(decoded.ok).toBe(false);
        expect(decoded.diagnostics[0].message).toMatch(/too large/);
        expect(MAX_SPEC_BYTES).toBe(4 * 1024 * 1024);
    });

    it('refuse a link that is too long', () => {
        expect(decodeSpec('a'.repeat(MAX_SPEC_TEXT + 1)).diagnostics[0].message).toMatch(
            /too long/,
        );
    });
});
