// Field inference: DuckDB column types plus a sample of rows -> the four field properties
// (docs/recon/data-and-fields.md §4 and §6). Pure, no DuckDB needed.
//
// The rules, like Tableau:
// - Numbers become continuous SUM measures. Text, dates and booleans become discrete
//   dimensions. ID-like numbers stay measures until the user changes them (§6.7).
// - A text column whose values are (nearly) all numbers, dates or booleans gets that type.
//   Values that don't fit become null, like Tableau does with mixed columns (§4.1).
// - Column names that look geographic get a geographic role. Latitude and longitude
//   default to AVG, and a numeric postcode is a dimension, not something to add up.
import type { Aggregation, ColumnField, DataType, GeoRole, Id } from '../spec/index.ts';

export interface ColumnInfo {
    name: string;
    sqlType: string;
}

// Share of the non-null sample values a type must cover to win in a text column
export const MIXED_TYPE_SHARE = 0.9;

// The data type a DuckDB column has as is, or undefined when we can only show it as text
// (TIME, INTERVAL, UUID, BLOB, lists, structs). Those get cast to VARCHAR in the view.
export function naturalDataType(sqlType: string): DataType | undefined {
    const type = sqlType.toUpperCase();
    if (/^U?(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)$/.test(type)) return 'integer';
    if (/^(INT[1248]?|LONG|SHORT)$/.test(type)) return 'integer';
    if (/^(DOUBLE|FLOAT[48]?|REAL|DECIMAL|NUMERIC)(\(.*\))?$/.test(type)) return 'float';
    if (type === 'BOOLEAN' || type === 'BOOL') return 'boolean';
    if (type === 'DATE') return 'date';
    if (type.startsWith('TIMESTAMP') || type === 'DATETIME') return 'datetime';
    if (type === 'VARCHAR' || type.startsWith('VARCHAR(') || type === 'TEXT') return 'string';
    return undefined;
}

// --- Reading text values ---

type TextClass = DataType | 'null';

function isLeapYear(year: number): boolean {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isRealDate(year: number, month: number, day: number): boolean {
    const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1]!;
}

// Only formats DuckDB's TRY_CAST reads the same way: yyyy-mm-dd and yyyy-mm-dd hh:mm[:ss]
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const datetimePattern = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
// No leading zeros: "00123" is a code, and reading it as 123 loses information
const integerPattern = /^[+-]?(?:0|[1-9]\d{0,17})$/;
const floatPattern = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// What one text value looks like
export function classifyText(value: string): TextClass {
    const text = value.trim();
    if (text === '') return 'null';
    if (integerPattern.test(text)) return 'integer';
    // Digits only but too long for BIGINT: an account or card number, not an amount
    if (/^[+-]?\d+$/.test(text)) return 'string';
    if (floatPattern.test(text)) return 'float';
    if (/^(true|false)$/i.test(text)) return 'boolean';

    const date = datePattern.exec(text);
    if (date) return isRealDate(+date[1]!, +date[2]!, +date[3]!) ? 'date' : 'string';

    const datetime = datetimePattern.exec(text);
    if (datetime) {
        const [, year, month, day, hour, minute, second = '0'] = datetime;
        const validTime = +hour! < 24 && +minute! < 60 && +second < 60;
        return isRealDate(+year!, +month!, +day!) && validTime ? 'datetime' : 'string';
    }
    return 'string';
}

// The type of a text column from a sample of its values
export function inferTextType(values: unknown[]): DataType {
    const counts = new Map<DataType, number>();
    let nonNull = 0;
    for (const value of values) {
        if (value === null || value === undefined) continue;
        const kind = classifyText(String(value));
        if (kind === 'null') continue;
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        nonNull++;
    }
    if (nonNull === 0) return 'string';

    // Whole numbers among decimals are decimals, dates among datetimes are datetimes
    const count = (type: DataType) => counts.get(type) ?? 0;
    // Narrowest first, so ties go to the narrower type
    const candidates: [DataType, number][] = [
        ['integer', count('integer')],
        ['float', count('float') + count('integer')],
        ['date', count('date')],
        ['datetime', count('datetime') + count('date')],
        ['boolean', count('boolean')],
    ];
    // The narrowest type that covers all values wins, else the one covering most values
    // if it reaches the share
    for (const [type, covered] of candidates) {
        if (covered === nonNull) return type;
    }
    const best = candidates.reduce((a, b) => (b[1] > a[1] ? b : a));
    return best[1] / nonNull >= MIXED_TYPE_SHARE ? best[0] : 'string';
}

// --- Names and geographic roles ---

const geoNames: Record<string, GeoRole> = {
    country: 'country',
    countryregion: 'country',
    nation: 'country',
    state: 'state',
    province: 'state',
    stateprovince: 'state',
    county: 'county',
    city: 'city',
    town: 'city',
    postcode: 'postcode',
    postalcode: 'postcode',
    zip: 'postcode',
    zipcode: 'postcode',
    latitude: 'latitude',
    lat: 'latitude',
    longitude: 'longitude',
    lon: 'longitude',
    lng: 'longitude',
    long: 'longitude',
};

export function guessGeoRole(column: string, dataType: DataType): GeoRole | undefined {
    const key = column.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const role = geoNames[key];
    if (!role) return undefined;

    const isNumber = dataType === 'integer' || dataType === 'float';
    if (role === 'latitude' || role === 'longitude') return isNumber ? role : undefined;
    if (role === 'postcode') return isNumber || dataType === 'string' ? role : undefined;
    return dataType === 'string' ? role : undefined;
}

// "order_date" -> "Order Date", "customer id" -> "Customer ID". Names that already have
// capitals are left alone apart from the underscores.
export function prettyName(column: string): string {
    const words = column.replace(/_+/g, ' ').trim().split(/\s+/);
    if (words.join('') === '') return column;
    const allLowerCase = column === column.toLowerCase();
    return words
        .map((word) => {
            if (word.toLowerCase() === 'id') return 'ID';
            return allLowerCase ? word.charAt(0).toUpperCase() + word.slice(1) : word;
        })
        .join(' ');
}

// --- Fields ---

export function defaultDimensionAggregation(dataType: DataType): Aggregation {
    return dataType === 'date' || dataType === 'datetime' ? 'max' : 'countd';
}

// One column -> one field, with id and name taken from the column
export function inferField(column: ColumnInfo, values: unknown[]): ColumnField {
    const natural = naturalDataType(column.sqlType);
    const dataType = natural === 'string' ? inferTextType(values) : (natural ?? 'string');
    const geoRole = guessGeoRole(column.name, dataType);
    const isNumber = dataType === 'integer' || dataType === 'float';

    const field: ColumnField = {
        id: column.name,
        name: prettyName(column.name),
        source: 'column',
        column: column.name,
        dataType,
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: defaultDimensionAggregation(dataType),
    };
    if (geoRole) field.geoRole = geoRole;

    // A numeric postcode is a code, not an amount
    if (isNumber && geoRole !== 'postcode') {
        field.role = 'measure';
        field.kind = 'continuous';
        field.defaultAggregation = geoRole ? 'avg' : 'sum';
    }
    return field;
}

// Make a name unique by adding " (2)", " (3)", ...
export function uniqueName(name: string, taken: Set<string>): string {
    let candidate = name;
    for (let n = 2; taken.has(candidate); n++) candidate = `${name} (${n})`;
    return candidate;
}

// Field ids starting with "$" are reserved for Measure Names / Measure Values
export function uniqueFieldId(column: string, taken: Set<Id>): Id {
    const base = column.startsWith('$') ? `_${column}` : column;
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${n}`;
    return candidate;
}

// All columns of a table -> fields. `sample` is a list of rows keyed by column name.
export function inferFields(
    columns: ColumnInfo[],
    sample: Record<string, unknown>[],
): ColumnField[] {
    const takenIds = new Set<Id>();
    const takenNames = new Set<string>();
    return columns.map((column) => {
        const values = sample.map((row) => row[column.name]);
        const field = inferField(column, values);
        field.id = uniqueFieldId(column.name, takenIds);
        field.name = uniqueName(field.name, takenNames);
        takenIds.add(field.id);
        takenNames.add(field.name);
        return field;
    });
}
