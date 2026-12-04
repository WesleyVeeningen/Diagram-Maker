// @vitest-environment node
import { readFileSync } from 'node:fs';
import { loadDataSource, type QueryEngine } from '../data/index.ts';
import { createNodeEngine } from '../data/nodeEngine.ts';
import { createWorkbook, type DataSource, type Workbook } from '../spec/index.ts';
import { rowsFromResult } from '../ui/canvas/rows.ts';
import {
    fingerprintSql,
    isSampleWorkbook,
    SAMPLE_FILE_NAME,
    SAMPLE_FINGERPRINT,
    sampleFile,
} from './sample.ts';

const fixture = readFileSync(new URL('../../fixtures/orders.csv', import.meta.url));

let engine: QueryEngine;
beforeAll(async () => {
    engine = await createNodeEngine();
});
afterAll(async () => {
    await engine?.close();
});

const query = async (sql: string) => rowsFromResult(await engine.run(sql));

function workbookOn(...dataSources: DataSource[]): Workbook {
    return { ...createWorkbook(), dataSources };
}

describe('the sample data', () => {
    it('is the orders fixture, byte for byte', async () => {
        const file = await sampleFile();
        if (file instanceof Blob) throw new Error('Expected bytes, got a File');
        expect(Buffer.from(file.bytes).equals(fixture)).toBe(true);
        expect(file.name).toBe(SAMPLE_FILE_NAME);
    });

    it('has the fingerprint the share check looks for', async () => {
        const dataSource = await loadDataSource(engine, await sampleFile());
        const [row] = await query(fingerprintSql(dataSource.id));
        expect({ n: Number(row.n), digest: row.digest }).toEqual(SAMPLE_FINGERPRINT);
    });

    it('a workbook on the sample is a sample workbook', async () => {
        const dataSource = await loadDataSource(engine, await sampleFile());
        expect(await isSampleWorkbook(workbookOn(dataSource), query)).toBe(true);
    });

    it('other rows under the same file name are not', async () => {
        const changed = fixture.toString('utf8').replace('24.50', '25.50');
        const dataSource = await loadDataSource(
            engine,
            {
                name: SAMPLE_FILE_NAME,
                bytes: new TextEncoder().encode(changed),
            },
            undefined,
            { id: 'changed' },
        );
        expect(await isSampleWorkbook(workbookOn(dataSource), query)).toBe(false);
    });

    it('other files and empty workbooks are not', async () => {
        const other = await loadDataSource(engine, {
            name: 'other.csv',
            bytes: new TextEncoder().encode('a,b\n1,2\n'),
        });
        expect(await isSampleWorkbook(workbookOn(other), query)).toBe(false);
        // Says it's the sample file, but has none of its columns
        const renamed: DataSource = {
            ...other,
            connection: {
                kind: 'file',
                fileName: SAMPLE_FILE_NAME,
                format: 'csv',
                embedded: false,
            },
        };
        expect(await isSampleWorkbook(workbookOn(renamed), query)).toBe(false);
        expect(await isSampleWorkbook(createWorkbook(), query)).toBe(false);
    });
});
