import { download, safeFileName } from './download.ts';

describe('safeFileName', () => {
    it('swaps characters file systems refuse for a dash', () => {
        expect(safeFileName('Sales: by/region?.csv')).toBe('Sales- by-region-.csv');
        expect(safeFileName('a\tb\u0000c.png')).toBe('a-b-c.png');
    });

    it('keeps unicode, drops leading dots and never ends up empty', () => {
        expect(safeFileName('  Łódź 東京.pdf ')).toBe('Łódź 東京.pdf');
        expect(safeFileName('..hidden.svg')).toBe('hidden.svg');
        expect(safeFileName('///')).toBe('---');
        expect(safeFileName('   ')).toBe('export');
    });
});

describe('download', () => {
    afterEach(() => vi.restoreAllMocks());

    it('clicks a hidden link to the file, then cleans up', () => {
        vi.useFakeTimers();
        const created = vi.fn(() => 'blob:test');
        const revoked = vi.fn();
        URL.createObjectURL = created;
        URL.revokeObjectURL = revoked;
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        const blob = new Blob(['a,b\r\n'], { type: 'text/csv' });
        download(blob, 'Sales/Region.csv');

        expect(created).toHaveBeenCalledWith(blob);
        const clicked = click.mock.contexts[0] as HTMLAnchorElement;
        expect(clicked.download).toBe('Sales-Region.csv');
        expect(clicked.href).toBe('blob:test');
        expect(document.querySelector('a')).toBeNull();
        expect(revoked).not.toHaveBeenCalled();
        vi.runAllTimers();
        expect(revoked).toHaveBeenCalledWith('blob:test');
        vi.useRealTimers();
    });
});
