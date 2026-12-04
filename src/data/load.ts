// Loading a file into DuckDB. Loading a local file is an extract in Tableau terms: the bytes
// are read once into table ds_<id>, and every query reads that columnar table. View
// dsv_<id> sits on top with the user's type changes, and exposes columns by field id.
import type { ColumnField, DataSource, Field, Id } from '../spec/index.ts';
import type { QueryEngine } from './engine.ts';
import {
    inferFields,
    naturalDataType,
    prettyName,
    uniqueFieldId,
    uniqueName,
    type ColumnInfo,
} from './infer.ts';
import { quoteIdent, quoteString, sqlTypeFor, tableName, viewName } from './sql.ts';

export type FileFormat = 'csv' | 'parquet' | 'json';

// A File from a file picker or drop, or bytes with a name (tests, .dmwx)
export type DataFile = File | { name: string; bytes: Uint8Array };

export interface LoadOptions {
    // Id for a new data source. Default: made from the file name
    id?: Id;
    // Extract filters as a SQL predicate, compiled by src/compiler (#21)
    extractWhere?: string;
}

// Rows used to guess the type of text columns
const SAMPLE_ROWS = 2000;

const formatsByExtension: Record<string, FileFormat> = {
    csv: 'csv',
    tsv: 'csv',
    txt: 'csv',
    parquet: 'parquet',
    pq: 'parquet',
    json: 'json',
    jsonl: 'json',
    ndjson: 'json',
};

function extensionOf(fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
}

export function formatOfFile(fileName: string): FileFormat {
    const format = formatsByExtension[extensionOf(fileName)];
    if (!format) throw new Error(`"${fileName}" is not a CSV, Parquet or JSON file`);
    return format;
}

// "Orders 2024.csv" -> "orders_2024"
export function idFromFileName(fileName: string): Id {
    const base = fileName.replace(/\.[^.]*$/, '');
    const id = base
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '_')
        .replace(/^_+|_+$/g, '');
    return id || 'data';
}

function readSql(format: FileFormat, path: string, fullSniff: boolean): string {
    const file = quoteString(path);
    if (format === 'parquet') return `read_parquet(${file})`;
    if (format === 'json') return `read_json_auto(${file})`;
    // Look at every row when the first rows weren't enough to get the types right
    return fullSniff ? `read_csv(${file}, sample_size = -1)` : `read_csv(${file})`;
}

async function describeTable(engine: QueryEngine, dataSourceId: Id): Promise<ColumnInfo[]> {
    const result = await engine.run(`DESCRIBE ${tableName(dataSourceId)}`);
    return result.arrow.toArray().map((row) => ({
        name: String(row.column_name),
        sqlType: String(row.column_type),
    }));
}

// A repeatable random sample of the text columns, for guessing their types
async function sampleTextColumns(
    engine: QueryEngine,
    dataSourceId: Id,
    columns: ColumnInfo[],
): Promise<Record<string, unknown>[]> {
    const textColumns = columns.filter((c) => naturalDataType(c.sqlType) === 'string');
    if (textColumns.length === 0) return [];
    const select = textColumns.map((c) => quoteIdent(c.name)).join(', ');
    const result = await engine.run(
        `SELECT ${select} FROM ${tableName(dataSourceId)} ` +
            `USING SAMPLE reservoir(${SAMPLE_ROWS} ROWS) REPEATABLE (42)`,
    );
    return result.arrow.toArray().map((row) => row.toJSON());
}

// On a reload, keep what the user did to columns that are still there, drop columns that
// are gone, and add new ones. Calcs, groups, bins and sets are kept as they are.
function mergeFields(existing: Field[], inferred: ColumnField[]): Field[] {
    const columns = new Set(inferred.map((f) => f.column));
    const kept = existing.filter((f) => f.source !== 'column' || columns.has(f.column));
    const known = new Set(kept.flatMap((f) => (f.source === 'column' ? [f.column] : [])));

    const takenIds = new Set(kept.map((f) => f.id));
    const takenNames = new Set(kept.map((f) => f.name));
    const added = inferred
        .filter((f) => !known.has(f.column))
        .map((f) => {
            const field = { ...f, id: uniqueFieldId(f.column, takenIds) };
            field.name = uniqueName(f.name, takenNames);
            takenIds.add(field.id);
            takenNames.add(field.name);
            return field;
        });
    return [...kept, ...added];
}

// SQL for view dsv_<id>: every column field by its id, cast when its type was changed.
// Pure, so the compiler tests can check it without DuckDB.
export function buildViewSql(dataSource: DataSource, columns: ColumnInfo[]): string {
    const typeOf = new Map(columns.map((c) => [c.name, c.sqlType]));
    const select = dataSource.fields.flatMap((field) => {
        if (field.source !== 'column') return [];
        const sqlType = typeOf.get(field.column);
        if (sqlType === undefined) {
            throw new Error(`Column "${field.column}" is not in the loaded file`);
        }
        const column = quoteIdent(field.column);
        const value =
            naturalDataType(sqlType) === field.dataType
                ? column
                : `TRY_CAST(${column} AS ${sqlTypeFor[field.dataType]})`;
        return [`${value} AS ${quoteIdent(field.id)}`];
    });
    // A view needs at least one column
    const list = select.length > 0 ? select.join(', ') : 'NULL AS "$none"';
    return `CREATE OR REPLACE VIEW ${viewName(dataSource.id)} AS SELECT ${list} FROM ${tableName(dataSource.id)}`;
}

// Rebuild the view after a field's type changed (or fields were added or removed)
export async function refreshView(engine: QueryEngine, dataSource: DataSource): Promise<void> {
    const columns = await describeTable(engine, dataSource.id);
    await engine.run(buildViewSql(dataSource, columns));
}

/** Loads a file into table `ds_<id>` (applying extract filters) and view `dsv_<id>`. */
export async function loadDataSource(
    engine: QueryEngine,
    file: DataFile,
    existing?: DataSource,
    opts: LoadOptions = {},
): Promise<DataSource> {
    if (existing && existing.transforms.length > 0) {
        throw new Error('Pivot and split are not supported yet');
    }
    const format = formatOfFile(file.name);
    const id = existing?.id ?? opts.id ?? idFromFileName(file.name);
    const data = file instanceof Blob ? file : file.bytes;

    // Copy the file into a table, then let go of the file
    const path = await engine.registerFile(`ds_${id}.${extensionOf(file.name)}`, data);
    const where = opts.extractWhere ? ` WHERE ${opts.extractWhere}` : '';
    const create = (fullSniff: boolean) =>
        `CREATE OR REPLACE TABLE ${tableName(id)} AS ` +
        `SELECT * FROM ${readSql(format, path, fullSniff)}${where}`;
    try {
        await engine.run(create(false));
    } catch (error) {
        // DuckDB guesses CSV types from the first rows. If a later row doesn't fit,
        // try again looking at all rows (slower, but only for such files).
        if (format !== 'csv') throw error;
        await engine.run(create(true));
    } finally {
        await engine.dropFile(`ds_${id}.${extensionOf(file.name)}`);
    }

    return dataSourceFromTable(engine, {
        id,
        name: existing?.name ?? prettyName(idFromFileName(file.name)),
        connection: {
            kind: 'file',
            fileName: file.name,
            format,
            embedded: existing?.connection.kind === 'file' && existing.connection.embedded,
        },
        existing,
    });
}

export interface TableSourceOptions {
    id: Id;
    name: string;
    connection: DataSource['connection'];
    // On a reload: keep the user's edits on columns that are still there
    existing?: DataSource;
    // Guess the type of text columns from a sample (default). Off for a live database
    // source, where the database's own types are what every query sees.
    inferText?: boolean;
}

/**
 * Table `ds_<id>` is loaded (from a file, or from a server extract): infer its fields and
 * build view `dsv_<id>` over it.
 */
export async function dataSourceFromTable(
    engine: QueryEngine,
    opts: TableSourceOptions,
): Promise<DataSource> {
    const { id, existing } = opts;
    // Columns and a sample -> fields
    const columns = await describeTable(engine, id);
    const sample = opts.inferText === false ? [] : await sampleTextColumns(engine, id, columns);
    const inferred = inferFields(columns, sample);

    const dataSource: DataSource = {
        id,
        name: opts.name,
        connection: opts.connection,
        extractFilters: existing?.extractFilters ?? [],
        dataSourceFilters: existing?.dataSourceFilters ?? [],
        transforms: [],
        fields: existing ? mergeFields(existing.fields, inferred) : inferred,
        hierarchies: existing?.hierarchies ?? [],
        weekStart: existing?.weekStart ?? 'sunday',
    };
    await engine.run(buildViewSql(dataSource, columns));
    return dataSource;
}

/** For `.dmwx`: the loaded table as Parquet bytes. Load them back with loadDataSource. */
export async function exportParquet(engine: QueryEngine, dataSourceId: Id): Promise<Uint8Array> {
    const name = `export_${dataSourceId}.parquet`;
    const path = await engine.registerFile(name, new Uint8Array());
    try {
        await engine.run(
            `COPY ${tableName(dataSourceId)} TO ${quoteString(path)} (FORMAT parquet, USE_TMP_FILE false)`,
        );
        return await engine.copyFileToBuffer(name);
    } finally {
        await engine.dropFile(name);
    }
}

// Remove a data source's table and view
export async function dropDataSource(engine: QueryEngine, dataSourceId: Id): Promise<void> {
    await engine.run(`DROP VIEW IF EXISTS ${viewName(dataSourceId)}`);
    await engine.run(`DROP TABLE IF EXISTS ${tableName(dataSourceId)}`);
}
