// Schemas, tables and columns, read from pg_catalog with bound parameters. A schema or
// table name from the client is only used in SQL after it was found here, and then quoted.
import type pg from 'pg';
import { ApiError } from './errors.ts';

export interface TableInfo {
    name: string;
    kind: 'table' | 'view';
}

export interface ColumnInfo {
    name: string;
    // The base type's OID (a domain counts as its base type)
    typeOid: number;
    // Text-like: compared with COLLATE "C" in live mode, like DuckDB's byte order
    collatable: boolean;
}

export interface ResolvedTable {
    schema: string;
    name: string;
    columns: ColumnInfo[];
}

// Postgres' own schemas: never listed, never read (their tables hold roles, settings and
// other sessions' queries, not data to chart)
const USER_SCHEMA = `n.nspname NOT IN ('pg_catalog', 'information_schema')
           AND n.nspname NOT LIKE 'pg\\_toast%'
           AND n.nspname NOT LIKE 'pg\\_temp\\_%'`;

// Schemas this user can use, without Postgres' own
export async function listSchemas(pool: pg.Pool): Promise<string[]> {
    const result = await pool.query<{ name: string }>(
        `SELECT n.nspname AS name
         FROM pg_catalog.pg_namespace n
         WHERE ${USER_SCHEMA}
           AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
         ORDER BY n.nspname`,
    );
    return result.rows.map((row) => row.name);
}

const RELKINDS = `('r', 'p', 'v', 'm', 'f')`;

// Tables and views in a schema this user may SELECT from
export async function listTables(pool: pg.Pool, schema: string): Promise<TableInfo[]> {
    const result = await pool.query<{ name: string; relkind: string }>(
        `SELECT c.relname AS name, c.relkind
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1
           AND ${USER_SCHEMA}
           AND c.relkind IN ${RELKINDS}
           AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
         ORDER BY c.relname`,
        [schema],
    );
    return result.rows.map((row) => ({
        name: row.name,
        kind: row.relkind === 'v' || row.relkind === 'm' ? 'view' : 'table',
    }));
}

// A table the client named -> its real schema, name and columns, or not_found
export async function resolveTable(
    pool: pg.Pool,
    schema: string,
    table: string,
): Promise<ResolvedTable> {
    const found = await pool.query<{ oid: number }>(
        `SELECT c.oid
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2
           AND ${USER_SCHEMA}
           AND c.relkind IN ${RELKINDS}
           AND pg_catalog.has_table_privilege(c.oid, 'SELECT')`,
        [schema, table],
    );
    const oid = found.rows[0]?.oid;
    if (oid === undefined) {
        throw new ApiError('not_found', `There is no table "${table}" in "${schema}" to read`);
    }
    const columns = await pool.query<{ name: string; type_oid: number; collation: number }>(
        `SELECT a.attname AS name,
                CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END AS type_oid,
                t.typcollation AS collation
         FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
         WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
         ORDER BY a.attnum`,
        [oid],
    );
    return {
        schema,
        name: table,
        columns: columns.rows.map((row) => ({
            name: row.name,
            typeOid: Number(row.type_oid),
            collatable: Number(row.collation) !== 0,
        })),
    };
}

// The names Postgres would read as a function call in `relation.name`: when the relation has
// no such column, `t.f` means f(t). Any function callable with one argument counts.
export async function functionNames(pool: pg.Pool, names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    const result = await pool.query<{ name: string }>(
        `SELECT DISTINCT p.proname AS name
         FROM pg_catalog.pg_proc p
         WHERE p.proname = ANY($1::text[])
           AND p.pronargs >= 1
           AND p.pronargs - p.pronargdefaults <= 1`,
        [names],
    );
    return result.rows.map((row) => row.name);
}
