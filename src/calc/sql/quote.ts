// Quoting for the calc SQL. Nothing the user typed reaches SQL as is: identifiers are
// double-quoted with "" escapes, strings single-quoted with '' escapes, dates checked against
// the ISO shape and numbers checked to be finite (architecture.md risk R7). src/calc can't
// import src/compiler, so these mirror the compiler's quoteId() and literal().
import type { DataType, Scalar } from '../../spec/index.ts';
import type { Level } from '../checker.ts';

export class CalcSqlError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CalcSqlError';
    }
}

// "my ""quoted"" name"
export function quoteId(name: string): string {
    if (name.includes('\0')) throw new CalcSqlError('A name contains a NUL character');
    return `"${name.replaceAll('"', '""')}"`;
}

// 'it''s'. DuckDB string literals have no backslash escapes, so '' is the only one needed.
export function stringLiteral(value: string): string {
    if (value.includes('\0')) throw new CalcSqlError('Text contains a NUL character');
    return `'${value.replaceAll("'", "''")}'`;
}

// Integers stay integers (DuckDB types 42 as INTEGER). Anything else is a DOUBLE, because
// DuckDB would read 0.1 as a DECIMAL, which divides and rounds differently.
export function numberLiteral(value: number, isInteger: boolean): string {
    if (!Number.isFinite(value)) throw new CalcSqlError(`Can't use ${value} in a calculation`);
    if (isInteger && Number.isSafeInteger(value)) return String(value);
    return `CAST(${String(value)} AS DOUBLE)`;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

export function dateLiteral(value: string, hasTime: boolean): string {
    if (hasTime) {
        if (!isoDateTime.test(value)) throw new CalcSqlError(`"${value}" is not a date and time`);
        return `TIMESTAMP '${value.replace('T', ' ')}'`;
    }
    if (!isoDate.test(value)) throw new CalcSqlError(`"${value}" is not a date (yyyy-mm-dd)`);
    return `DATE '${value}'`;
}

// A parameter's current value, typed by the parameter
export function scalarLiteral(value: Scalar, dataType: DataType): string {
    if (value === null) return `CAST(NULL AS ${sqlType(dataType)})`;
    switch (dataType) {
        case 'boolean':
            if (typeof value !== 'boolean') break;
            return value ? 'TRUE' : 'FALSE';
        case 'integer':
            if (typeof value !== 'number' || !Number.isInteger(value)) break;
            return numberLiteral(value, true);
        case 'float':
            if (typeof value !== 'number') break;
            return numberLiteral(value, false);
        case 'string':
            if (typeof value !== 'string') break;
            return stringLiteral(value);
        case 'date':
        case 'datetime':
            if (typeof value !== 'string') break;
            // A datetime parameter may hold a plain date; a date one may not hold a time
            if (dataType === 'datetime' && isoDate.test(value)) return dateLiteral(value, false);
            return dateLiteral(value, dataType === 'datetime');
    }
    throw new CalcSqlError(`The value ${JSON.stringify(value)} is not a ${dataType}`);
}

export function sqlType(dataType: DataType): string {
    switch (dataType) {
        case 'string':
            return 'VARCHAR';
        case 'integer':
            return 'BIGINT';
        case 'float':
            return 'DOUBLE';
        case 'boolean':
            return 'BOOLEAN';
        case 'date':
            return 'DATE';
        case 'datetime':
            return 'TIMESTAMP';
    }
}

// try(): NULL instead of an error, so one bad row can't fail the whole view. DuckDB refuses
// aggregates inside try(), so an aggregate-level expression goes without it (and a bad
// value there still fails the query).
export function guard(sql: string, level: Level): string {
    return level === 'aggregate' ? sql : `try(${sql})`;
}
