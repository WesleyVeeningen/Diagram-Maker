// Shared setup for the LOD tests: the sample tables of docs/recon/calculations.md §0 in
// DuckDB (blocking Node build, like src/compiler/duckdbTesting.ts), as data sources, and
// small builders for sheets, pills and calcs. Only for tests in the node environment.
import path from 'node:path';
import { createRequire } from 'node:module';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { compile } from '../../compiler/compile.ts';
import { plainRows } from '../../compiler/duckdbTesting.ts';
import type { CompileOptions, Row } from '../../compiler/types.ts';
import { emptySheet } from '../../spec/helpers/workbook.ts';
import type {
    CalcField,
    DataSource,
    DataType,
    Field,
    Filter,
    Pill,
    Scalar,
    Sheet,
} from '../../spec/index.ts';

const require = createRequire(import.meta.url);
const distFolder = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));

const sqlTypes: Record<DataType, string> = {
    string: 'VARCHAR',
    integer: 'INTEGER',
    float: 'DOUBLE',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'TIMESTAMP',
};

// calculations.md §0: `Sales`, 8 rows
export const salesRows: Scalar[][] = [
    ['East', 'Furniture', 2023, 100],
    ['East', 'Furniture', 2024, 150],
    ['East', 'Tech', 2023, 200],
    ['East', 'Tech', 2024, 250],
    ['West', 'Furniture', 2023, 80],
    ['West', 'Furniture', 2024, 120],
    ['West', 'Tech', 2023, 300],
    ['West', 'Tech', 2024, 220],
];

// calculations.md §0: `Orders`, 6 rows
export const ordersRows: Scalar[][] = [
    [1, 'Ann', 'East', 2023, 100],
    [2, 'Ann', 'East', 2024, 50],
    [3, 'Bob', 'East', 2024, 200],
    [4, 'Cid', 'West', 2023, 150],
    [5, 'Cid', 'West', 2024, 150],
    [6, 'Dee', 'West', 2024, 70],
];

function column(id: string, name: string, dataType: DataType): Field {
    const measure = dataType === 'float';
    return {
        id,
        name,
        source: 'column',
        column: id,
        dataType,
        role: measure ? 'measure' : 'dimension',
        kind: measure ? 'continuous' : 'discrete',
        defaultAggregation: measure ? 'sum' : 'countd',
    };
}

function dataSource(id: string, fields: Field[]): DataSource {
    return {
        id,
        name: id[0].toUpperCase() + id.slice(1),
        connection: { kind: 'file', fileName: `${id}.csv`, format: 'csv', embedded: false },
        extractFilters: [],
        dataSourceFilters: [],
        transforms: [],
        fields,
        hierarchies: [],
        weekStart: 'sunday',
    };
}

export const salesSource = dataSource('sales', [
    column('region', 'Region', 'string'),
    column('category', 'Category', 'string'),
    column('year', 'Year', 'integer'),
    column('sales', 'Sales', 'float'),
]);

export const ordersSource = dataSource('orders', [
    column('order', 'Order', 'integer'),
    column('customer', 'Customer', 'string'),
    column('region', 'Region', 'string'),
    column('year', 'Year', 'integer'),
    column('sales', 'Sales', 'float'),
]);

function literal(value: Scalar): string {
    if (value === null) return 'NULL';
    if (typeof value === 'number') return String(value);
    return `'${String(value).replaceAll("'", "''")}'`;
}

// A table "dsv_<id>" with the rows, typed like the data source's column fields
function createTable(run: (sql: string) => unknown, source: DataSource, rows: Scalar[][]) {
    const fields = source.fields.filter((field) => field.source === 'column');
    const values = rows.map((row) => `(${row.map(literal).join(', ')})`).join(', ');
    const casts = fields
        .map((field, i) => `CAST(c${i} AS ${sqlTypes[field.dataType]}) AS "${field.id}"`)
        .join(', ');
    const names = fields.map((_, i) => `c${i}`).join(', ');
    run(
        `CREATE TABLE "dsv_${source.id}" AS SELECT ${casts} FROM (VALUES ${values}) AS v(${names})`,
    );
}

// DuckDB with dsv_sales and dsv_orders
export async function openSamples() {
    const bundles = {
        mvp: { mainModule: path.join(distFolder, 'duckdb-mvp.wasm'), mainWorker: '' },
        eh: { mainModule: path.join(distFolder, 'duckdb-eh.wasm'), mainWorker: '' },
    };
    const db = await createDuckDB(bundles, new VoidLogger(), NODE_RUNTIME);
    await db.instantiate();
    const connection = db.connect();
    const run = (sql: string): Row[] => plainRows(connection.query(sql));
    createTable(run, salesSource, salesRows);
    createTable(run, ordersSource, ordersRows);
    return { run, close: () => connection.close() };
}

// A calculated field. Aggregate formulas are AGG measures, the rest SUM measures unless
// told otherwise.
export function calc(
    id: string,
    name: string,
    formula: string,
    extra: Partial<CalcField> = {},
): CalcField {
    return {
        id,
        name,
        source: 'calc',
        formula,
        dataType: 'float',
        role: 'measure',
        kind: 'continuous',
        defaultAggregation: 'sum',
        ...extra,
    };
}

export const withCalcs = (source: DataSource, ...calcs: CalcField[]): DataSource => ({
    ...source,
    fields: [...source.fields, ...calcs],
});

export const dim = (id: string, field: string, extra: Partial<Pill> = {}): Pill => ({
    id,
    field,
    ...extra,
});

// A pill used as a measure, also on a dimension field (COUNTD([Customer]))
export const measure = (id: string, field: string, aggregation: Pill['aggregation']): Pill => ({
    id,
    field,
    role: 'measure',
    kind: 'continuous',
    aggregation,
});

export const listFilter = (
    id: string,
    field: string,
    stage: Filter['stage'],
    values: string[],
): Filter => ({ id, field, stage, condition: { kind: 'list', values, exclude: false } });

export function sheetOn(source: DataSource, parts: Partial<Sheet>): Sheet {
    return { ...emptySheet('s1', 'Sheet', source.id), ...parts };
}

// compile(), failing the test with the diagnostics when it isn't ok
export function compileSheet(sheet: Sheet, source: DataSource, options?: CompileOptions) {
    const result = compile(sheet, source, options);
    if (!result.ok || !result.sql) {
        throw new Error(`compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    }
    return { ...result, sql: result.sql };
}

// Rounds every number in the rows, so float sums compare exactly
export function rounded(rows: Row[], digits = 4): Row[] {
    const factor = 10 ** digits;
    return rows.map((row) =>
        Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
                key,
                typeof value === 'number' ? Math.round(value * factor) / factor : value,
            ]),
        ),
    );
}
