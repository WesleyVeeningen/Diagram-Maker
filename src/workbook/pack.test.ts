import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { examples, type DataSource, type Migration, type Workbook } from '../spec/index.ts';
import { MANIFEST_PATH, packWorkbook, unpackWorkbook, WORKBOOK_PATH } from './pack.ts';
import { saveWorkbook } from './save.ts';

const base = examples[0].workbook;
const orders = base.dataSources[0];

// The orders workbook with its file embedded, plus a second embedded file with an id that
// isn't safe as a file name, and a server source whose data never goes in the package
function packagedWorkbook(): Workbook {
    const embedded = (dataSource: DataSource, id: string, fileName: string): DataSource => ({
        ...dataSource,
        id,
        name: fileName,
        connection: { kind: 'file', fileName, format: 'csv', embedded: true },
    });
    return {
        ...base,
        dataSources: [
            embedded(orders, orders.id, 'orders.csv'),
            embedded(orders, 'returns/2024 ü', 'returns.csv'),
            {
                ...orders,
                id: 'warehouse',
                name: 'Warehouse',
                connection: {
                    kind: 'server',
                    server: 'db',
                    database: 'shop',
                    table: 'orders',
                    mode: 'live',
                },
            },
        ],
    };
}

// Parquet-looking bytes: the magic at both ends and every byte value in between
function fakeParquet(seed: number, length = 4096): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 31 + seed) % 256;
    bytes.set(strToU8('PAR1'), 0);
    bytes.set(strToU8('PAR1'), length - 4);
    return bytes;
}

const parquet: Record<string, Uint8Array> = {
    orders: fakeParquet(1),
    'returns/2024 ü': fakeParquet(2, 10_000),
};

async function exportData(id: string): Promise<Uint8Array> {
    if (!parquet[id]) throw new Error(`Not loaded: ${id}`);
    return parquet[id];
}

// Rebuild a package with some entries swapped out
function repack(bytes: Uint8Array, change: (entries: Zippable) => void): Uint8Array {
    const entries: Zippable = unzipSync(bytes);
    change(entries);
    return zipSync(entries);
}

function errorOf(bytes: Uint8Array): string {
    const result = unpackWorkbook(bytes);
    expect(result.ok).toBe(false);
    return result.diagnostics[0].message;
}

describe('pack -> unpack', () => {
    it('gives the same spec and byte-for-byte the same Parquet back', async () => {
        const workbook = packagedWorkbook();
        const result = unpackWorkbook(await packWorkbook(workbook, exportData));

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.diagnostics).toEqual([]);
        expect(result.value.workbook).toEqual(workbook);
        expect(Object.keys(result.value.data).sort()).toEqual(['orders', 'returns/2024 ü']);
        expect(result.value.data.orders).toEqual(parquet.orders);
        expect(result.value.data['returns/2024 ü']).toEqual(parquet['returns/2024 ü']);
    });

    it('holds workbook.json, a manifest and one Parquet file per embedded source', async () => {
        const entries = unzipSync(await packWorkbook(packagedWorkbook(), exportData));
        expect(Object.keys(entries).sort()).toEqual([
            'data/orders.parquet',
            'data/returns%2F2024%20%C3%BC.parquet',
            MANIFEST_PATH,
            WORKBOOK_PATH,
        ]);
        expect(strFromU8(entries[WORKBOOK_PATH])).toBe(saveWorkbook(packagedWorkbook()));
        expect(JSON.parse(strFromU8(entries[MANIFEST_PATH]))).toEqual({
            format: 'diagram-maker-packaged-workbook',
            packageVersion: 1,
            specVersion: 1,
            data: [
                { dataSourceId: 'orders', path: 'data/orders.parquet', byteLength: 4096 },
                {
                    dataSourceId: 'returns/2024 ü',
                    path: 'data/returns%2F2024%20%C3%BC.parquet',
                    byteLength: 10_000,
                },
            ],
        });
    });

    it('only exports embedded file sources', async () => {
        const asked: string[] = [];
        await packWorkbook(packagedWorkbook(), (id) => {
            asked.push(id);
            return exportData(id);
        });
        expect(asked).toEqual(['orders', 'returns/2024 ü']);

        // The examples link to orders.csv without embedding it, so nothing is exported
        const entries = unzipSync(await packWorkbook(base, exportData));
        expect(Object.keys(entries).sort()).toEqual([MANIFEST_PATH, WORKBOOK_PATH]);
    });

    it('gives the same bytes for the same workbook', async () => {
        const first = await packWorkbook(packagedWorkbook(), exportData);
        const second = await packWorkbook(packagedWorkbook(), exportData);
        expect(second).toEqual(first);
    });

    it('fails when a data source cannot be exported', async () => {
        await expect(
            packWorkbook(packagedWorkbook(), async () =>
                Promise.reject(new Error('engine closed')),
            ),
        ).rejects.toThrow('engine closed');
    });
});

describe('unpack: files it refuses', () => {
    it('a corrupt file', async () => {
        expect(errorOf(strToU8('not a zip at all'))).toMatch(/isn't a valid zip/);
        const bytes = await packWorkbook(packagedWorkbook(), exportData);
        expect(errorOf(bytes.slice(0, bytes.length / 2))).toMatch(/isn't a valid zip/);
    });

    it('a zip without a manifest or workbook', async () => {
        const bytes = await packWorkbook(packagedWorkbook(), exportData);
        expect(errorOf(repack(bytes, (e) => delete e[MANIFEST_PATH]))).toMatch(/no manifest\.json/);
        expect(errorOf(repack(bytes, (e) => delete e[WORKBOOK_PATH]))).toMatch(/no workbook\.json/);
        expect(errorOf(zipSync({ 'readme.txt': strToU8('hi') }))).toMatch(/no manifest\.json/);
    });

    it('a manifest that is not ours', async () => {
        const bytes = await packWorkbook(packagedWorkbook(), exportData);
        const withManifest = (text: string) =>
            repack(bytes, (e) => {
                e[MANIFEST_PATH] = strToU8(text);
            });
        expect(errorOf(withManifest('{'))).toMatch(/manifest\.json isn't valid JSON/);
        expect(errorOf(withManifest('{"format": "something-else"}'))).toMatch(
            /doesn't match the package format/,
        );
        const escaping = {
            format: 'diagram-maker-packaged-workbook',
            packageVersion: 1,
            specVersion: 1,
            data: [{ dataSourceId: 'orders', path: '../orders.parquet', byteLength: 1 }],
        };
        expect(errorOf(withManifest(JSON.stringify(escaping)))).toMatch(
            /doesn't match the package format/,
        );
    });

    it('a package from a newer version', async () => {
        const bytes = await packWorkbook(packagedWorkbook(), exportData);
        const newer = repack(bytes, (e) => {
            const manifest = JSON.parse(strFromU8(e[MANIFEST_PATH] as Uint8Array));
            e[MANIFEST_PATH] = strToU8(JSON.stringify({ ...manifest, packageVersion: 2 }));
        });
        expect(errorOf(newer)).toMatch(/newer version \(package version 2/);
    });

    it('a workbook.json the spec refuses, with the same message as a .dmw', async () => {
        const bytes = await packWorkbook(packagedWorkbook(), exportData);
        const future = repack(bytes, (e) => {
            e[WORKBOOK_PATH] = strToU8(JSON.stringify({ ...packagedWorkbook(), version: 9 }));
        });
        expect(errorOf(future)).toMatch(/newer version/);
    });
});

describe('unpack: damaged but usable', () => {
    it('opens with a warning when an embedded source has no data', async () => {
        const bytes = repack(await packWorkbook(packagedWorkbook(), exportData), (e) => {
            delete e['data/orders.parquet'];
        });
        const result = unpackWorkbook(bytes);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(Object.keys(result.value.data)).toEqual(['returns/2024 ü']);
        expect(result.diagnostics).toEqual([
            {
                severity: 'warning',
                message:
                    'The data for "orders.csv" is missing from this package. Load the file again.',
                path: ['dataSources', 0],
            },
        ]);
    });

    it('warns when a data file is not the size the manifest says', async () => {
        const bytes = repack(await packWorkbook(packagedWorkbook(), exportData), (e) => {
            e['data/orders.parquet'] = fakeParquet(1, 100);
        });
        const result = unpackWorkbook(bytes);
        expect(result.ok).toBe(true);
        expect(result.diagnostics).toMatchObject([
            { severity: 'warning', message: expect.stringMatching(/100 bytes.*4096/) },
        ]);
    });

    it('runs migrations on the workbook inside', async () => {
        const bytes = repack(await packWorkbook(packagedWorkbook(), exportData), (e) => {
            const v0: Partial<Workbook> = packagedWorkbook();
            delete v0.version;
            e[WORKBOOK_PATH] = strToU8(JSON.stringify(v0));
        });
        const addVersion: Migration = {
            from: 0,
            to: 1,
            up: (raw) => ({ ...(raw as object), version: 1 }),
        };
        expect(errorOf(bytes)).toMatch('No migration from version 0');
        const result = unpackWorkbook(bytes, { migrations: [addVersion] });
        expect(result.ok && result.value.workbook).toEqual(packagedWorkbook());
    });
});

// Sets the unpacked size the central directory claims for one entry, like a zip bomb does
function claimSize(bytes: Uint8Array, name: string, size: number): Uint8Array {
    const out = bytes.slice();
    const view = new DataView(out.buffer);
    for (let i = 0; i + 46 <= out.length; i++) {
        if (view.getUint32(i, true) !== 0x02014b50) continue;
        const nameLength = view.getUint16(i + 28, true);
        if (strFromU8(out.subarray(i + 46, i + 46 + nameLength)) === name) {
            view.setUint32(i + 24, size, true);
            return out;
        }
    }
    throw new Error(`No central directory entry for ${name}`);
}

describe('unpack: size caps (zip bombs)', () => {
    it('refuses a zip whose entries claim more than the cap, before inflating them', async () => {
        const packed = await packWorkbook(packagedWorkbook(), exportData);
        // 600 MB claimed for a few kilobytes on disk
        const bomb = claimSize(packed, WORKBOOK_PATH, 600 * 1024 * 1024);
        expect(errorOf(bomb)).toMatch(/too large to open: it unpacks to more than 512 MB/);
    });

    it('refuses a real bomb: little on disk, a lot once inflated', () => {
        // 8 MB of zeros deflates to a few kilobytes
        const bomb = zipSync({ [WORKBOOK_PATH]: new Uint8Array(8 * 1024 * 1024) }, { level: 9 });
        expect(bomb.byteLength).toBeLessThan(64 * 1024);
        const result = unpackWorkbook(bomb, { limits: { maxTotalBytes: 4 * 1024 * 1024 } });
        expect(result.ok).toBe(false);
        expect(result.diagnostics[0].message).toMatch(/too large to open/);
    });

    it('counts every entry, also the ones it would skip', () => {
        const files: Zippable = {};
        for (let i = 0; i < 1001; i++) files[`junk/${i}.txt`] = strToU8('x');
        expect(errorOf(zipSync(files))).toMatch(/too many files to open \(more than 1000\)/);
    });

    it('refuses a file larger than the cap before reading it', () => {
        const big = new Uint8Array(2048);
        const result = unpackWorkbook(big, { limits: { maxTotalBytes: 1024 } });
        expect(result.ok).toBe(false);
        expect(result.diagnostics[0].message).toMatch(/too large to open: it is over/);
    });

    it('still opens a package under the caps', async () => {
        const packed = await packWorkbook(packagedWorkbook(), exportData);
        const result = unpackWorkbook(packed, { limits: { maxEntries: 4 } });
        expect(result.ok).toBe(true);
    });
});
