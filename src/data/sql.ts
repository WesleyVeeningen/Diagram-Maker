// Small helpers for building SQL safely. Spec strings never go into SQL unquoted (risk R7).
import type { DataType, Id } from '../spec/index.ts';

// "my ""column""" — always quote, so any name (spaces, unicode, keywords) is safe
export function quoteIdent(name: string): string {
    return `"${name.replaceAll('"', '""')}"`;
}

// 'it''s' — a text value as a SQL string literal
export function quoteString(value: string): string {
    return `'${value.replaceAll("'", "''")}'`;
}

// The loaded table and the view with the user's type changes, per data source
export function tableName(dataSourceId: Id): string {
    return quoteIdent(`ds_${dataSourceId}`);
}

export function viewName(dataSourceId: Id): string {
    return quoteIdent(`dsv_${dataSourceId}`);
}

// The DuckDB type we cast to when the user changes a field's data type
export const sqlTypeFor: Record<DataType, string> = {
    string: 'VARCHAR',
    integer: 'BIGINT',
    float: 'DOUBLE',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'TIMESTAMP',
};
