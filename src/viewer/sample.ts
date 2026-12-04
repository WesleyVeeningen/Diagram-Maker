// The built-in sample data: the orders table from fixtures/ (sample/orders.csv is a copy;
// a test keeps the two the same). It is the only data a #spec= link can show, because the
// viewer already has it: the link carries the spec and the viewer brings the rows.
import { quoteIdent, tableName, type DataFile } from '../data/index.ts';
import type { DataSource, Workbook } from '../spec/index.ts';

export const SAMPLE_FILE_NAME = 'orders.csv';

// Loaded on demand, so the editor's first paint doesn't carry it
export async function sampleFile(): Promise<DataFile> {
    const { default: text } = await import('./sample/orders.csv?raw');
    return { name: SAMPLE_FILE_NAME, bytes: new TextEncoder().encode(text) };
}

// A data source that says it is the sample file. Its rows still have to match (below).
export function namesSample(dataSource: DataSource): boolean {
    return (
        dataSource.connection.kind === 'file' &&
        dataSource.connection.fileName === SAMPLE_FILE_NAME &&
        dataSource.extractFilters.length === 0 &&
        dataSource.transforms.length === 0
    );
}

// A digest of the loaded rows, read straight from the table (not the view, so renamed or
// retyped fields don't change it). It fails on a table without these columns.
export function fingerprintSql(dataSourceId: string): string {
    const col = (name: string) => quoteIdent(name);
    const text = (name: string) => `CAST(${col(name)} AS VARCHAR)`;
    const line = [
        col('order_id'),
        col('product'),
        text('order_date'),
        col('region'),
        col('city'),
        text('sales'),
        text('quantity'),
        text('discount'),
        text('profit'),
    ].join(', ');
    return (
        `SELECT count(*) AS n, md5(string_agg(concat_ws('|', ${line}), ',' ` +
        `ORDER BY ${col('order_id')}, ${col('product')}, ${col('sales')})) AS digest ` +
        `FROM ${tableName(dataSourceId)}`
    );
}

// The fingerprint of sample/orders.csv as loadDataSource reads it. sample.test.ts checks it.
export const SAMPLE_FINGERPRINT = { n: 50, digest: '4c2d00d692b035b6f062589638eacbdd' };

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

// True when every data source of the workbook is the sample data, rows and all, so a
// #spec= link shows exactly what the editor shows. A workbook without data isn't shared
// this way: there'd be nothing to see.
export async function isSampleWorkbook(workbook: Workbook, query: Query): Promise<boolean> {
    if (workbook.dataSources.length === 0) return false;
    if (!workbook.dataSources.every(namesSample)) return false;
    for (const dataSource of workbook.dataSources) {
        try {
            const [row] = await query(fingerprintSql(dataSource.id));
            if (Number(row?.n) !== SAMPLE_FINGERPRINT.n) return false;
            if (row?.digest !== SAMPLE_FINGERPRINT.digest) return false;
        } catch {
            // Not the sample's columns
            return false;
        }
    }
    return true;
}
