// CSV export: a query result as RFC 4180 text. Every value is written exactly as the
// query returned it: numbers at full precision, dates and times as ISO 8601, null as an
// empty field (an empty string is a quoted "" so the two stay apart), unicode as UTF-8.
// Files for download also guard against formula injection (OWASP "CSV Injection"): a text
// cell that a spreadsheet would read as a formula gets a leading apostrophe.
import * as arrow from 'apache-arrow';
import type { QueryResult } from '../data/engine.ts';
import type { Scalar } from '../spec/index.ts';

/** A column to write: its name in the result, and the header text (defaults to the name). */
export type CsvColumn = string | { name: string; caption?: string };

/** Plain rows, like assemble() gives: one object per row, keyed by column name. */
export type CsvRow = Readonly<Record<string, Scalar | bigint | Date | undefined>>;

export type CsvSource = QueryResult | arrow.Table | readonly CsvRow[];

export interface CsvOptions {
    /**
     * Which columns to write and in what order, with their header text. Defaults to every
     * column of the result. The compiler's `plan.columns` fit here as they are.
     */
    columns?: readonly CsvColumn[];
    /** Start with a UTF-8 byte order mark, so Excel reads the file as UTF-8. Off by default. */
    bom?: boolean;
    /**
     * Neutralise text that a spreadsheet would run as a formula (it starts with = + - @, a
     * tab or a line break) by putting an apostrophe in front, as OWASP recommends. Only text
     * values and header captions are touched: numbers, dates and decimals never are, so a
     * real -5 stays a number. On by default in toCSV (a file for people to open), off in
     * csvText (the exact values, for code).
     */
    escapeFormulas?: boolean;
}

const BOM = '﻿';
const NEWLINE = '\r\n';

/** The CSV as a string (without the byte order mark). */
export function csvText(source: CsvSource, options: CsvOptions = {}): string {
    const table = isArrowTable(source) ? source : isQueryResult(source) ? source.arrow : null;

    // Columns: the ones asked for, or all of them
    const columns = (options.columns ?? defaultColumns(source, table)).map((column) =>
        typeof column === 'string' ? { name: column, caption: column } : column,
    );
    const text = options.escapeFormulas ? escapeFormula : (value: string) => value;

    // One array of formatted values per column
    const cells: string[][] = columns.map((column) =>
        table
            ? arrowColumn(table, column.name, text)
            : rowColumn(source as readonly CsvRow[], column.name, text),
    );

    const rowCount = table ? table.numRows : (source as readonly CsvRow[]).length;
    const lines = [columns.map((column) => quote(text(column.caption ?? column.name))).join(',')];
    for (let row = 0; row < rowCount; row++) {
        lines.push(cells.map((column) => column[row]).join(','));
    }
    return lines.join(NEWLINE) + NEWLINE;
}

/** The CSV as a file, `text/csv` in UTF-8, with formulas escaped unless asked not to. */
export function toCSV(source: CsvSource, options: CsvOptions = {}): Blob {
    const text = csvText(source, { ...options, escapeFormulas: options.escapeFormulas ?? true });
    return new Blob([options.bom ? BOM + text : text], { type: 'text/csv;charset=utf-8' });
}

// ─── Columns ─────────────────────────────────────────────────────────────────────────

// By shape, not instanceof: DuckDB-WASM's tables come from its own copy of apache-arrow
function isArrowTable(source: CsvSource): source is arrow.Table {
    return 'schema' in source && 'getChild' in source && 'numRows' in source;
}

function isQueryResult(source: CsvSource): source is QueryResult {
    return !Array.isArray(source) && 'arrow' in source;
}

function defaultColumns(source: CsvSource, table: arrow.Table | null): string[] {
    if (table) return table.schema.fields.map((field) => field.name);
    // Plain rows: every key in the order it first shows up
    const names = new Set<string>();
    for (const row of source as readonly CsvRow[])
        for (const name of Object.keys(row)) names.add(name);
    return [...names];
}

// What to do with a text value before it is quoted: escape it, or keep it as is
type TextCell = (value: string) => string;

function arrowColumn(table: arrow.Table, name: string, text: TextCell): string[] {
    const vector = table.getChild(name);
    if (!vector) throw new Error(`The result has no column "${name}"`);
    const out: string[] = [];
    // Chunk by chunk, so timestamps can be read from their raw 64-bit values
    let row = 0;
    for (const data of vector.data) {
        for (let i = 0; i < data.length; i++, row++) {
            out.push(vector.isValid(row) ? quote(arrowValue(vector, row, data, i, text)) : '');
        }
    }
    return out;
}

function rowColumn(rows: readonly CsvRow[], name: string, text: TextCell): string[] {
    return rows.map((row) => {
        const value = row[name];
        if (value === null || value === undefined) return '';
        return quote(typeof value === 'string' ? text(value) : plainValue(value));
    });
}

// ─── Values ──────────────────────────────────────────────────────────────────────────

/** RFC 4180: quote a field holding a comma, quote or line break, doubling inner quotes. */
function quote(text: string): string {
    if (text === '') return '""';
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Formula injection (OWASP): Excel, Sheets and LibreOffice run a cell that starts with one of
 * these as a formula, including the full-width forms some locales accept. A tab or line
 * break in front is stripped first, so it can hide one.
 */
const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;
// Text that is just a number ("-5", "+0.25", "1e-3") is no formula, so it is left alone
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** A text value a spreadsheet would run, made inert with a leading apostrophe. */
export function escapeFormula(value: string): string {
    return FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

/** Value `row` of `vector`, which is value `i` of its chunk `data`. */
function arrowValue(
    vector: arrow.Vector,
    row: number,
    data: arrow.Data,
    i: number,
    text: TextCell,
): string {
    const type = data.type;
    if (arrow.DataType.isTimestamp(type)) {
        // The getter rounds to milliseconds; the raw value keeps micro- and nanoseconds
        const raw = BigInt((data.values as BigInt64Array)[i]);
        return timestampIso(raw, type.unit, type.timezone ?? null);
    }
    if (arrow.DataType.isDate(type)) {
        // Days or milliseconds since 1970, read back as milliseconds
        return dateIso(Number(vector.get(row)));
    }
    if (arrow.DataType.isTime(type)) {
        return timeIso(BigInt(vector.get(row) as number | bigint), type.unit);
    }
    if (arrow.DataType.isDecimal(type)) {
        // Arrow gives the unscaled integer; put the point back
        return withScale(String(vector.get(row)), type.scale);
    }
    const value: unknown = vector.get(row);
    return typeof value === 'string' ? text(value) : plainValue(value);
}

function plainValue(value: unknown): string {
    if (typeof value === 'string') return value;
    // String() gives the shortest text that reads back as the same number
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean')
        return String(value);
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Uint8Array)
        return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
    // Lists and structs as JSON
    return JSON.stringify(value, (_key, inner: unknown) =>
        typeof inner === 'bigint' ? inner.toString() : inner,
    );
}

function withScale(unscaled: string, scale: number): string {
    if (scale <= 0) return unscaled;
    const negative = unscaled.startsWith('-');
    const digits = (negative ? unscaled.slice(1) : unscaled).padStart(scale + 1, '0');
    const whole = digits.slice(0, -scale);
    return `${negative ? '-' : ''}${whole}.${digits.slice(-scale)}`;
}

function dateIso(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

const PER_SECOND: Record<arrow.TimeUnit, bigint> = {
    [arrow.TimeUnit.SECOND]: 1n,
    [arrow.TimeUnit.MILLISECOND]: 1_000n,
    [arrow.TimeUnit.MICROSECOND]: 1_000_000n,
    [arrow.TimeUnit.NANOSECOND]: 1_000_000_000n,
};

/** The fraction of a second as ".123456", trailing zeros dropped, or nothing. */
function fraction(ticks: bigint, unit: arrow.TimeUnit): string {
    if (ticks === 0n) return '';
    const width = String(PER_SECOND[unit]).length - 1;
    return '.' + String(ticks).padStart(width, '0').replace(/0+$/, '');
}

/** A timestamp as "2024-01-02T03:04:05.678901", with a Z when it is in UTC. */
function timestampIso(raw: bigint, unit: arrow.TimeUnit, timezone: string | null): string {
    const perSecond = PER_SECOND[unit];
    // Floor division, so times before 1970 keep a positive fraction
    let seconds = raw / perSecond;
    let ticks = raw % perSecond;
    if (ticks < 0n) {
        ticks += perSecond;
        seconds -= 1n;
    }
    const whole = new Date(Number(seconds) * 1000).toISOString().slice(0, 19);
    return whole + fraction(ticks, unit) + (timezone ? 'Z' : '');
}

/** A time of day as "12:34:56.789". */
function timeIso(raw: bigint, unit: arrow.TimeUnit): string {
    const perSecond = PER_SECOND[unit];
    const seconds = Number(raw / perSecond);
    const pad = (n: number) => String(n).padStart(2, '0');
    const clock = `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
    return clock + fraction(raw % perSecond, unit);
}
