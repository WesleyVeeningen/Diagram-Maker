// A DuckDB result (Arrow) as the plain rows assemble() reads: one object per mark, keyed
// by column name, with dates as ISO strings and 64-bit numbers as plain numbers.
import * as arrow from 'apache-arrow';
import type { Row } from '../../compiler/index.ts';
import type { QueryResult } from '../../data/index.ts';
import type { Scalar } from '../../spec/index.ts';

type Convert = (value: unknown) => Scalar;

const isoDate = (value: unknown) => new Date(Number(value)).toISOString().slice(0, 10);
const isoDateTime = (value: unknown) => new Date(Number(value)).toISOString().slice(0, 19);

// One converter per column, picked once from its Arrow type
function converterFor(type: arrow.DataType): Convert {
    if (arrow.DataType.isDecimal(type)) {
        const scale = type.scale;
        return (value) => arrow.util.bigNumToNumber(value as never, scale);
    }
    if (arrow.DataType.isDate(type)) return isoDate;
    if (arrow.DataType.isTimestamp(type)) return isoDateTime;
    return (value) => (typeof value === 'bigint' ? Number(value) : (value as Scalar));
}

export function rowsFromResult(result: QueryResult): Row[] {
    const table = result.arrow;
    const columns = table.schema.fields.map((field, index) => ({
        name: field.name,
        vector: table.getChildAt(index)!,
        convert: converterFor(field.type),
    }));

    // Read column by column: cheaper than building an Arrow row proxy per row
    const rows: Row[] = Array.from({ length: table.numRows }, () => ({}));
    for (const column of columns) {
        for (let i = 0; i < rows.length; i++) {
            const value: unknown = column.vector.get(i);
            rows[i][column.name] =
                value === null || value === undefined ? null : column.convert(value);
        }
    }
    return rows;
}
