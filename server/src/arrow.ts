// Postgres rows -> Arrow record batches. Rows come in as Postgres' own text (every type
// parser is switched off), so nothing is guessed: each column's type OID picks the Arrow
// type, and the text is read the one way Postgres writes it (DateStyle ISO, TimeZone UTC).
// The browser's DuckDB-WASM loads these batches like a file, and live results have the same
// column types DuckDB would give.
import * as arrow from 'apache-arrow';

// Type OIDs from pg_type.dat (stable across Postgres versions)
const OID = {
    bool: 16,
    int8: 20,
    int2: 21,
    int4: 23,
    float4: 700,
    float8: 701,
    numeric: 1700,
    date: 1082,
    timestamp: 1114,
    timestamptz: 1184,
} as const;

export interface PgColumn {
    name: string;
    typeOid: number;
}

type Reader = (text: string) => unknown;

interface ColumnPlan {
    type: arrow.DataType;
    read: Reader;
}

const MS_PER_DAY = 86_400_000;

// 'yyyy-mm-dd' (Postgres ISO output). BC dates and infinity become null.
function readDate(text: string): number | null {
    const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return null;
    const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isFinite(ms) ? Math.floor(ms / MS_PER_DAY) * MS_PER_DAY : null;
}

// 'yyyy-mm-dd hh:mm:ss[.ffffff][+hh[:mm]]', in UTC because the session's TimeZone is UTC
function readTimestamp(text: string): number | null {
    const match =
        /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([+-])(\d{2})(?::?(\d{2}))?)?$/.exec(
            text,
        );
    if (!match) return null;
    const [, y, mo, d, h, mi, s, fraction, sign, offsetH, offsetM] = match;
    const ms = Math.floor(Number(`0.${fraction ?? '0'}`) * 1000);
    let value = Date.UTC(
        Number(y),
        Number(mo) - 1,
        Number(d),
        Number(h),
        Number(mi),
        Number(s),
        ms,
    );
    if (sign) {
        const offset = (Number(offsetH) * 60 + Number(offsetM ?? 0)) * 60_000;
        value += sign === '+' ? -offset : offset;
    }
    return Number.isFinite(value) ? value : null;
}

function readFloat(text: string): number {
    if (text === 'NaN') return NaN;
    if (text === 'Infinity') return Infinity;
    if (text === '-Infinity') return -Infinity;
    return Number(text);
}

const asText: ColumnPlan = { type: new arrow.Utf8(), read: (text) => text };

export function planColumn(typeOid: number): ColumnPlan {
    switch (typeOid) {
        case OID.bool:
            return { type: new arrow.Bool(), read: (text) => text === 't' };
        case OID.int2:
        case OID.int4:
            return { type: new arrow.Int32(), read: (text) => Number(text) };
        case OID.int8:
            return { type: new arrow.Int64(), read: (text) => BigInt(text) };
        case OID.float4:
        case OID.float8:
        case OID.numeric:
            // DuckDB reads money and ratios as DOUBLE too, and the app needs plain numbers
            return { type: new arrow.Float64(), read: readFloat };
        case OID.date:
            return { type: new arrow.DateDay(), read: readDate };
        case OID.timestamp:
            return { type: new arrow.TimestampMillisecond(), read: readTimestamp };
        case OID.timestamptz:
            return { type: new arrow.TimestampMillisecond('UTC'), read: readTimestamp };
        default:
            // text, varchar, char, uuid, json, intervals, arrays: as Postgres writes them
            return asText;
    }
}

export interface BatchBuilder {
    schema: arrow.Schema;
    // Rows in array mode, every value Postgres' text or null
    batch(rows: (string | null)[][]): arrow.RecordBatch;
}

export function batchBuilder(columns: PgColumn[]): BatchBuilder {
    // Duplicate names (SELECT a, a) are legal SQL; Arrow keeps them apart by position
    const plans = columns.map((column) => planColumn(column.typeOid));
    const fields = columns.map((column, i) => new arrow.Field(column.name, plans[i]!.type, true));
    const schema = new arrow.Schema(fields);
    return {
        schema,
        batch(rows) {
            const children = plans.map((plan, c) => {
                const values = rows.map((row) => {
                    const text = row[c];
                    return text === null || text === undefined ? null : plan.read(text);
                });
                return arrow.vectorFromArray(values, plan.type).data[0]!;
            });
            const data = arrow.makeData({
                type: new arrow.Struct(fields),
                length: rows.length,
                nullCount: 0,
                children,
            });
            return new arrow.RecordBatch(schema, data);
        },
    };
}
