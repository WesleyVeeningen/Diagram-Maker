// DuckDB in Node for the compiler's integration tests: the blocking build, no worker
// (like tests/unit/duckdb.test.ts). Loads fixtures/orders.csv as table "ds_orders" typed
// the way the orders data source says, with the view "dsv_orders" over it. Only for tests in the node environment.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import type { DataSource, DataType, Scalar } from '../spec/index.ts';
import type { Row } from './types.ts';

const require = createRequire(import.meta.url);
const distFolder = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));

export const ordersCsvPath = path.resolve(import.meta.dirname, '../../fixtures/orders.csv');

const sqlTypes: Record<DataType, string> = {
    string: 'VARCHAR',
    integer: 'INTEGER',
    float: 'DOUBLE',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'TIMESTAMP',
};

export async function openOrders(dataSource: DataSource) {
    const bundles = {
        mvp: { mainModule: path.join(distFolder, 'duckdb-mvp.wasm'), mainWorker: '' },
        eh: { mainModule: path.join(distFolder, 'duckdb-eh.wasm'), mainWorker: '' },
    };
    const db = await createDuckDB(bundles, new VoidLogger(), NODE_RUNTIME);
    await db.instantiate();
    db.registerFileText('orders.csv', fs.readFileSync(ordersCsvPath, 'utf8'));
    const connection = db.connect();

    // Column types from the data source, so dates are DATE and money is DOUBLE
    const columns = dataSource.fields
        .filter((field) => field.source === 'column')
        .map((field) => `'${field.column}': '${sqlTypes[field.dataType]}'`)
        .join(', ');
    connection.query(
        `CREATE TABLE ds_orders AS SELECT * FROM read_csv('orders.csv', header = true, columns = {${columns}})`,
    );
    // Like src/data's view: every column field by its id
    const viewColumns = dataSource.fields
        .filter((field) => field.source === 'column')
        .map((field) => `"${field.column}" AS "${field.id}"`)
        .join(', ');
    connection.query(`CREATE VIEW dsv_orders AS SELECT ${viewColumns} FROM ds_orders`);

    // Runs a query and gives plain rows
    const run = (sql: string) => plainRows(connection.query(sql));

    return { run, close: () => connection.close() };
}

// An Arrow result as plain rows: dates as ISO strings, 64-bit ints as numbers
export function plainRows(table: {
    schema: { fields: { name: string; type: unknown }[] };
    toArray(): { toJSON(): unknown }[];
}): Row[] {
    const fields = table.schema.fields.map((field) => ({
        name: field.name,
        type: String(field.type),
    }));
    return table.toArray().map((record) => {
        const raw = record.toJSON() as Record<string, unknown>;
        const row: Row = {};
        for (const field of fields) row[field.name] = toScalar(raw[field.name], field.type);
        return row;
    });
}

function toScalar(value: unknown, type: string): Scalar {
    if (value === null || value === undefined) return null;
    if (typeof value === 'bigint') return Number(value);
    if (type.startsWith('Date')) return new Date(Number(value)).toISOString().slice(0, 10);
    if (type.startsWith('Timestamp')) return new Date(Number(value)).toISOString().slice(0, 19);
    return value as Scalar;
}
