// The function catalog: every function the calc language knows, with its signatures, level
// rule, return type rule and docs. The checker uses it to type calls and the calc editor uses it
// for autocomplete and hover help. List from docs/recon/calculations.md §1.4.
import type { DataType } from '../spec/index.ts';

export type FunctionCategory =
    'number' | 'string' | 'date' | 'conversion' | 'logical' | 'aggregate' | 'tableCalc';

// What a call does to the aggregation level (calculations.md §2.1)
// - row: works per value, takes the level of its arguments
// - aggregate: turns row values into one value per mark
// - tableCalc: runs on aggregated marks after the query
export type FunctionLevel = 'row' | 'aggregate' | 'tableCalc';

// What an argument accepts:
// - number, string, boolean, date: that type (number = integer or float, date = date or datetime)
// - any: every type
// - T: any type, but all T arguments must share it
// - N: a number; all N arguments together decide integer or float
// - D: a date; all D arguments together decide date or datetime
// - datepart, order: a string, and when it is a literal it must be one of the allowed words
export type ParamType =
    'number' | 'string' | 'boolean' | 'date' | 'any' | 'T' | 'N' | 'D' | 'datepart' | 'order';

// Return type: a fixed type, or the type the T, N or D arguments settled on
export type ReturnType = DataType | 'T' | 'N' | 'D';

export interface FunctionParam {
    name: string;
    type: ParamType;
    optional: boolean;
}

export interface FunctionSignature {
    // As shown in autocomplete: "LEFT(string: string, count: number) -> string"
    label: string;
    params: FunctionParam[];
    returns: ReturnType;
    level: FunctionLevel;
}

export interface FunctionDef {
    name: string;
    category: FunctionCategory;
    signatures: FunctionSignature[];
    description: string;
    example: string;
}

// Allowed words for the 'datepart' and 'order' parameter types
export const DATE_PARTS = [
    'year',
    'quarter',
    'month',
    'dayofyear',
    'day',
    'weekday',
    'week',
    'hour',
    'minute',
    'second',
    'iso-year',
    'iso-quarter',
    'iso-week',
    'iso-weekday',
];
export const SORT_ORDERS = ['asc', 'desc'];

const PARAM_TYPES = new Set<string>([
    'number',
    'string',
    'boolean',
    'date',
    'any',
    'T',
    'N',
    'D',
    'datepart',
    'order',
]);
const RETURN_TYPES = new Set<string>([
    'string',
    'integer',
    'float',
    'boolean',
    'date',
    'datetime',
    'T',
    'N',
    'D',
]);

// Reads a signature written as "NAME(a: number, b?: string) -> float".
// A ? after the parameter name makes it optional.
export function parseSignature(label: string, level: FunctionLevel): FunctionSignature {
    const match = /^([A-Z_0-9]+)\((.*)\) -> (\w+)$/.exec(label);
    if (!match) throw new Error(`Bad function signature: ${label}`);
    const [, , paramText, returns] = match;
    if (!RETURN_TYPES.has(returns)) throw new Error(`Bad return type in: ${label}`);

    const params: FunctionParam[] = [];
    if (paramText.trim() !== '') {
        for (const part of paramText.split(',')) {
            const paramMatch = /^\s*(\w+)(\?)?: (\w+)\s*$/.exec(part);
            if (!paramMatch || !PARAM_TYPES.has(paramMatch[3])) {
                throw new Error(`Bad parameter "${part}" in: ${label}`);
            }
            params.push({
                name: paramMatch[1],
                optional: paramMatch[2] === '?',
                type: paramMatch[3] as ParamType,
            });
        }
    }
    return { label, params, returns: returns as ReturnType, level };
}

interface FunctionInput {
    category: FunctionCategory;
    level: FunctionLevel;
    // Signature strings; a { sig, level } object overrides the level for one overload
    signatures: (string | { sig: string; level: FunctionLevel })[];
    description: string;
    example: string;
}

function define(input: FunctionInput): FunctionDef {
    const signatures = input.signatures.map((entry) =>
        typeof entry === 'string'
            ? parseSignature(entry, input.level)
            : parseSignature(entry.sig, entry.level),
    );
    const name = signatures[0].label.slice(0, signatures[0].label.indexOf('('));
    return {
        name,
        category: input.category,
        signatures,
        description: input.description,
        example: input.example,
    };
}

// Shorthand for the many row-level functions with a single signature
function row(category: FunctionCategory, sig: string, description: string, example: string) {
    return define({ category, level: 'row', signatures: [sig], description, example });
}

function aggregate(sig: string | string[], description: string, example: string) {
    const signatures = Array.isArray(sig) ? sig : [sig];
    return define({ category: 'aggregate', level: 'aggregate', signatures, description, example });
}

function tableCalc(sig: string | string[], description: string, example: string) {
    const signatures = Array.isArray(sig) ? sig : [sig];
    return define({ category: 'tableCalc', level: 'tableCalc', signatures, description, example });
}

export const functionCatalog: FunctionDef[] = [
    // --- Number ---
    row('number', 'ABS(number: N) -> N', 'Absolute value of a number.', 'ABS(-7) = 7'),
    row('number', 'ACOS(number: number) -> float', 'Arc cosine, in radians.', 'ACOS(1) = 0'),
    row('number', 'ASIN(number: number) -> float', 'Arc sine, in radians.', 'ASIN(0) = 0'),
    row('number', 'ATAN(number: number) -> float', 'Arc tangent, in radians.', 'ATAN(0) = 0'),
    row(
        'number',
        'ATAN2(y: number, x: number) -> float',
        'Angle in radians between the x axis and the point (x, y).',
        'ROUND(ATAN2(1, 1), 3) = 0.785',
    ),
    row(
        'number',
        'CEILING(number: number) -> integer',
        'Rounds up to the nearest integer.',
        'CEILING(2.1) = 3',
    ),
    row('number', 'COS(angle: number) -> float', 'Cosine of an angle in radians.', 'COS(0) = 1'),
    row(
        'number',
        'COT(angle: number) -> float',
        'Cotangent of an angle in radians.',
        'COT(PI()/4) = 1',
    ),
    row(
        'number',
        'DEGREES(angle: number) -> float',
        'Converts radians to degrees.',
        'DEGREES(PI()) = 180',
    ),
    row(
        'number',
        'DIV(dividend: number, divisor: number) -> integer',
        'Integer division: the whole part of dividend / divisor.',
        'DIV(7, 2) = 3',
    ),
    row(
        'number',
        'EXP(number: number) -> float',
        'e raised to the given power.',
        'ROUND(EXP(1), 3) = 2.718',
    ),
    row(
        'number',
        'FLOOR(number: number) -> integer',
        'Rounds down to the nearest integer.',
        'FLOOR(2.9) = 2',
    ),
    row('number', 'LN(number: number) -> float', 'Natural logarithm.', 'LN(EXP(2)) = 2'),
    row(
        'number',
        'LOG(number: number, base?: number) -> float',
        'Logarithm, base 10 unless a base is given.',
        'LOG(1000) = 3',
    ),
    row('number', 'PI() -> float', 'The constant pi.', 'ROUND(PI(), 5) = 3.14159'),
    row(
        'number',
        'POWER(number: number, power: number) -> float',
        'Raises a number to a power. Same as number ^ power.',
        'POWER(2, 10) = 1024',
    ),
    row(
        'number',
        'RADIANS(angle: number) -> float',
        'Converts degrees to radians.',
        'RADIANS(180) = PI()',
    ),
    row(
        'number',
        'ROUND(number: N, decimals?: number) -> N',
        'Rounds to the given number of decimals (0 by default).',
        'ROUND(3.14159, 2) = 3.14',
    ),
    row('number', 'SIGN(number: number) -> integer', 'Returns -1, 0 or 1.', 'SIGN(-4) = -1'),
    row('number', 'SIN(angle: number) -> float', 'Sine of an angle in radians.', 'SIN(0) = 0'),
    row('number', 'SQRT(number: number) -> float', 'Square root.', 'SQRT(16) = 4'),
    row('number', 'SQUARE(number: N) -> N', 'A number times itself.', 'SQUARE(5) = 25'),
    row('number', 'TAN(angle: number) -> float', 'Tangent of an angle in radians.', 'TAN(0) = 0'),
    row(
        'number',
        'ZN(expression: N) -> N',
        'Returns the value, or 0 when it is NULL.',
        'ZN([Profit])',
    ),

    // --- String ---
    row(
        'string',
        'ASCII(string: string) -> integer',
        'Code of the first character.',
        "ASCII('A') = 65",
    ),
    row(
        'string',
        'CHAR(code: number) -> string',
        'The character with the given code.',
        "CHAR(65) = 'A'",
    ),
    row(
        'string',
        'CONTAINS(string: string, substring: string) -> boolean',
        'True when the string contains the substring.',
        "CONTAINS([Product], 'Chair')",
    ),
    row(
        'string',
        'ENDSWITH(string: string, substring: string) -> boolean',
        'True when the string ends with the substring.',
        "ENDSWITH([City], 'ville')",
    ),
    row(
        'string',
        'FIND(string: string, substring: string, start?: number) -> integer',
        'Position (1-based) of the substring, or 0 when it is not found.',
        "FIND('Calculation', 'cul') = 4",
    ),
    row(
        'string',
        'FINDNTH(string: string, substring: string, occurrence: number) -> integer',
        'Position of the nth occurrence of the substring.',
        "FINDNTH('a-b-c', '-', 2) = 4",
    ),
    row(
        'string',
        'LEFT(string: string, count: number) -> string',
        'The first count characters.',
        "LEFT('Furniture', 3) = 'Fur'",
    ),
    row('string', 'LEN(string: string) -> integer', 'Number of characters.', "LEN('East') = 4"),
    row('string', 'LOWER(string: string) -> string', 'Lower-case copy.', "LOWER('East') = 'east'"),
    row(
        'string',
        'LTRIM(string: string) -> string',
        'Removes leading spaces.',
        "LTRIM('  a') = 'a'",
    ),
    row(
        'string',
        'MID(string: string, start: number, length?: number) -> string',
        'Characters from a 1-based start position, optionally limited to a length.',
        "MID('Furniture', 4, 3) = 'nit'",
    ),
    row(
        'string',
        'PROPER(string: string) -> string',
        'Capitalizes the first letter of every word.',
        "PROPER('new york') = 'New York'",
    ),
    row(
        'string',
        'REPLACE(string: string, substring: string, replacement: string) -> string',
        'Replaces every occurrence of the substring.',
        "REPLACE('a-b', '-', '+') = 'a+b'",
    ),
    row(
        'string',
        'RIGHT(string: string, count: number) -> string',
        'The last count characters.',
        "RIGHT('Furniture', 3) = 'ure'",
    ),
    row(
        'string',
        'RTRIM(string: string) -> string',
        'Removes trailing spaces.',
        "RTRIM('a  ') = 'a'",
    ),
    row('string', 'SPACE(count: number) -> string', 'A string of count spaces.', "SPACE(2) = '  '"),
    row(
        'string',
        'SPLIT(string: string, delimiter: string, token: number) -> string',
        'The nth piece between delimiters. A negative token counts from the end.',
        "SPLIT('a-b-c', '-', 2) = 'b'",
    ),
    row(
        'string',
        'STARTSWITH(string: string, substring: string) -> boolean',
        'True when the string starts with the substring.',
        "STARTSWITH([State], 'New')",
    ),
    row(
        'string',
        'TRIM(string: string) -> string',
        'Removes leading and trailing spaces.',
        "TRIM('  a  ') = 'a'",
    ),
    row('string', 'UPPER(string: string) -> string', 'Upper-case copy.', "UPPER('East') = 'EAST'"),
    row(
        'string',
        'REGEXP_EXTRACT(string: string, pattern: string) -> string',
        'The part of the string matched by the first capture group.',
        "REGEXP_EXTRACT('abc 123', '(\\d+)') = '123'",
    ),
    row(
        'string',
        'REGEXP_EXTRACT_NTH(string: string, pattern: string, index: number) -> string',
        'The part of the string matched by the nth capture group.',
        "REGEXP_EXTRACT_NTH('ab12', '([a-z]+)(\\d+)', 2) = '12'",
    ),
    row(
        'string',
        'REGEXP_MATCH(string: string, pattern: string) -> boolean',
        'True when the pattern matches part of the string.',
        "REGEXP_MATCH([Product], '^Chair')",
    ),
    row(
        'string',
        'REGEXP_REPLACE(string: string, pattern: string, replacement: string) -> string',
        'Replaces every match of the pattern.',
        "REGEXP_REPLACE('a1b2', '\\d', '') = 'ab'",
    ),

    // --- Date ---
    row(
        'date',
        'DATEADD(date_part: datepart, interval: number, date: D) -> D',
        'Adds a number of date parts to a date.',
        "DATEADD('month', 3, #2024-01-31#)",
    ),
    row(
        'date',
        'DATEDIFF(date_part: datepart, start: date, end: date, week_start?: string) -> integer',
        'Number of date part boundaries between two dates.',
        "DATEDIFF('year', #2023-12-31#, #2024-01-01#) = 1",
    ),
    row(
        'date',
        'DATENAME(date_part: datepart, date: date, week_start?: string) -> string',
        'Name of the date part, as a string.',
        "DATENAME('month', #2024-03-01#) = 'March'",
    ),
    row(
        'date',
        'DATEPARSE(format: string, string: string) -> datetime',
        'Reads a string as a date using a format.',
        "DATEPARSE('dd.MM.yyyy', '31.01.2024')",
    ),
    row(
        'date',
        'DATEPART(date_part: datepart, date: date, week_start?: string) -> integer',
        'Value of the date part, as an integer.',
        "DATEPART('quarter', #2024-05-01#) = 2",
    ),
    row(
        'date',
        'DATETRUNC(date_part: datepart, date: D, week_start?: string) -> D',
        'Truncates the date to the start of the date part.',
        "DATETRUNC('month', #2024-05-17#) = #2024-05-01#",
    ),
    row('date', 'DAY(date: date) -> integer', 'Day of the month.', 'DAY(#2024-05-17#) = 17'),
    row(
        'date',
        'ISDATE(string: string) -> boolean',
        'True when the string is a valid date.',
        "ISDATE('2024-02-30') = FALSE",
    ),
    row(
        'date',
        'MAKEDATE(year: number, month: number, day: number) -> date',
        'Builds a date from its parts.',
        'MAKEDATE(2024, 1, 31)',
    ),
    row(
        'date',
        'MAKEDATETIME(date: date, time: date) -> datetime',
        'Combines a date and a time.',
        'MAKEDATETIME(#2024-01-31#, #2024-01-01 13:45:00#)',
    ),
    row(
        'date',
        'MAKETIME(hour: number, minute: number, second: number) -> datetime',
        'Builds a time from its parts.',
        'MAKETIME(13, 45, 0)',
    ),
    row(
        'date',
        'MONTH(date: date) -> integer',
        'Month number, 1 to 12.',
        'MONTH(#2024-05-17#) = 5',
    ),
    row('date', 'NOW() -> datetime', 'The current date and time.', 'NOW()'),
    row(
        'date',
        'QUARTER(date: date) -> integer',
        'Quarter number, 1 to 4.',
        'QUARTER(#2024-05-17#) = 2',
    ),
    row('date', 'TODAY() -> date', 'The current date.', 'TODAY()'),
    row(
        'date',
        'WEEK(date: date) -> integer',
        'Week number of the year.',
        'WEEK(#2024-01-10#) = 2',
    ),
    row('date', 'YEAR(date: date) -> integer', 'The year.', 'YEAR(#2024-05-17#) = 2024'),
    row(
        'date',
        'ISOYEAR(date: date) -> integer',
        'ISO 8601 week-numbering year.',
        'ISOYEAR(#2024-12-30#) = 2025',
    ),
    row(
        'date',
        'ISOQUARTER(date: date) -> integer',
        'ISO 8601 quarter.',
        'ISOQUARTER(#2024-05-17#) = 2',
    ),
    row(
        'date',
        'ISOWEEK(date: date) -> integer',
        'ISO 8601 week number.',
        'ISOWEEK(#2024-12-30#) = 1',
    ),
    row(
        'date',
        'ISOWEEKDAY(date: date) -> integer',
        'ISO 8601 weekday, Monday = 1.',
        'ISOWEEKDAY(#2024-05-17#) = 5',
    ),

    // --- Type conversion ---
    row(
        'conversion',
        'STR(expression: any) -> string',
        'Converts a value to a string.',
        'STR(42) = "42"',
    ),
    row(
        'conversion',
        'INT(expression: any) -> integer',
        'Converts a value to an integer, truncating toward zero.',
        'INT(-2.7) = -2',
    ),
    row(
        'conversion',
        'FLOAT(expression: any) -> float',
        'Converts a value to a float.',
        "FLOAT('3.5') = 3.5",
    ),
    row(
        'conversion',
        'DATE(expression: any) -> date',
        'Converts a value to a date.',
        "DATE('2024-01-31')",
    ),
    row(
        'conversion',
        'DATETIME(expression: any) -> datetime',
        'Converts a value to a datetime.',
        "DATETIME('2024-01-31 13:45:00')",
    ),

    // --- Logical ---
    row(
        'logical',
        'IIF(test: boolean, then: T, else: T, unknown?: T) -> T',
        'Returns then when the test is true, else when false, and unknown (or NULL) when the test is NULL.',
        "IIF([Profit] > 0, 'Profit', 'Loss')",
    ),
    row(
        'logical',
        'IFNULL(expression: T, fallback: T) -> T',
        'Returns the value, or the fallback when it is NULL.',
        'IFNULL([Discount], 0)',
    ),
    row(
        'logical',
        'ISNULL(expression: any) -> boolean',
        'True when the value is NULL.',
        'ISNULL([Ship Date])',
    ),

    // --- Aggregate ---
    // MIN and MAX of two values are row-level; with one argument they aggregate
    define({
        category: 'aggregate',
        level: 'aggregate',
        signatures: ['MIN(expression: T) -> T', { sig: 'MIN(a: T, b: T) -> T', level: 'row' }],
        description: 'Smallest value over the rows of a mark, or the smaller of two values.',
        example: 'MIN([Order Date])',
    }),
    define({
        category: 'aggregate',
        level: 'aggregate',
        signatures: ['MAX(expression: T) -> T', { sig: 'MAX(a: T, b: T) -> T', level: 'row' }],
        description: 'Largest value over the rows of a mark, or the larger of two values.',
        example: 'MAX([Order Date])',
    }),
    aggregate('SUM(expression: N) -> N', 'Sum of the values. NULLs are skipped.', 'SUM([Sales])'),
    aggregate(
        'AVG(expression: number) -> float',
        'Average of the values. NULLs are skipped.',
        'AVG([Discount])',
    ),
    aggregate(
        'COUNT(expression: any) -> integer',
        'Number of non-NULL values.',
        'COUNT([Order ID])',
    ),
    aggregate(
        'COUNTD(expression: any) -> integer',
        'Number of distinct non-NULL values.',
        'COUNTD([Customer Name])',
    ),
    aggregate(
        'ATTR(expression: T) -> T',
        'The value when every row of the mark has the same one, otherwise * (mixed).',
        'ATTR([Region])',
    ),
    aggregate('MEDIAN(expression: number) -> float', 'Median of the values.', 'MEDIAN([Sales])'),
    aggregate(
        'PERCENTILE(expression: number, percentile: number) -> float',
        'The value at a percentile between 0 and 1.',
        'PERCENTILE([Sales], 0.9)',
    ),
    aggregate('STDEV(expression: number) -> float', 'Sample standard deviation.', 'STDEV([Sales])'),
    aggregate(
        'STDEVP(expression: number) -> float',
        'Population standard deviation.',
        'STDEVP([Sales])',
    ),
    aggregate('VAR(expression: number) -> float', 'Sample variance.', 'VAR([Sales])'),
    aggregate('VARP(expression: number) -> float', 'Population variance.', 'VARP([Sales])'),
    aggregate(
        'CORR(a: number, b: number) -> float',
        'Pearson correlation of two expressions.',
        'CORR([Sales], [Profit])',
    ),
    aggregate(
        'COVAR(a: number, b: number) -> float',
        'Sample covariance.',
        'COVAR([Sales], [Profit])',
    ),
    aggregate(
        'COVARP(a: number, b: number) -> float',
        'Population covariance.',
        'COVARP([Sales], [Profit])',
    ),

    // --- Table calculation ---
    tableCalc(
        'RUNNING_SUM(expression: N) -> N',
        'Running total from the first mark of the partition.',
        'RUNNING_SUM(SUM([Sales]))',
    ),
    tableCalc(
        'RUNNING_AVG(expression: number) -> float',
        'Running average.',
        'RUNNING_AVG(SUM([Sales]))',
    ),
    tableCalc(
        'RUNNING_COUNT(expression: any) -> integer',
        'Running count of non-NULL values.',
        'RUNNING_COUNT(SUM([Sales]))',
    ),
    tableCalc('RUNNING_MIN(expression: T) -> T', 'Running minimum.', 'RUNNING_MIN(SUM([Sales]))'),
    tableCalc('RUNNING_MAX(expression: T) -> T', 'Running maximum.', 'RUNNING_MAX(SUM([Sales]))'),
    tableCalc(
        'WINDOW_SUM(expression: N, start?: number, end?: number) -> N',
        'Sum over a window of marks. Offsets are relative to the current mark; the default is the whole partition.',
        'WINDOW_SUM(SUM([Sales]), -2, 0)',
    ),
    tableCalc(
        'WINDOW_AVG(expression: number, start?: number, end?: number) -> float',
        'Average over a window of marks.',
        'WINDOW_AVG(SUM([Sales]), -2, 0)',
    ),
    tableCalc(
        'WINDOW_MIN(expression: T, start?: number, end?: number) -> T',
        'Minimum over a window of marks.',
        'WINDOW_MIN(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_MAX(expression: T, start?: number, end?: number) -> T',
        'Maximum over a window of marks.',
        'WINDOW_MAX(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_COUNT(expression: any, start?: number, end?: number) -> integer',
        'Count of non-NULL values over a window of marks.',
        'WINDOW_COUNT(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_MEDIAN(expression: number, start?: number, end?: number) -> float',
        'Median over a window of marks.',
        'WINDOW_MEDIAN(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_PERCENTILE(expression: number, percentile: number, start?: number, end?: number) -> float',
        'Percentile over a window of marks.',
        'WINDOW_PERCENTILE(SUM([Sales]), 0.9)',
    ),
    tableCalc(
        'WINDOW_STDEV(expression: number, start?: number, end?: number) -> float',
        'Sample standard deviation over a window.',
        'WINDOW_STDEV(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_STDEVP(expression: number, start?: number, end?: number) -> float',
        'Population standard deviation over a window.',
        'WINDOW_STDEVP(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_VAR(expression: number, start?: number, end?: number) -> float',
        'Sample variance over a window.',
        'WINDOW_VAR(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_VARP(expression: number, start?: number, end?: number) -> float',
        'Population variance over a window.',
        'WINDOW_VARP(SUM([Sales]))',
    ),
    tableCalc(
        'WINDOW_CORR(a: number, b: number, start?: number, end?: number) -> float',
        'Correlation over a window of marks.',
        'WINDOW_CORR(SUM([Sales]), SUM([Profit]))',
    ),
    tableCalc(
        'WINDOW_COVAR(a: number, b: number, start?: number, end?: number) -> float',
        'Sample covariance over a window of marks.',
        'WINDOW_COVAR(SUM([Sales]), SUM([Profit]))',
    ),
    tableCalc(
        'WINDOW_COVARP(a: number, b: number, start?: number, end?: number) -> float',
        'Population covariance over a window of marks.',
        'WINDOW_COVARP(SUM([Sales]), SUM([Profit]))',
    ),
    tableCalc(
        'LOOKUP(expression: T, offset: number) -> T',
        'The value of the mark at an offset from the current one, or NULL past the edge.',
        'LOOKUP(SUM([Sales]), -1)',
    ),
    tableCalc(
        'PREVIOUS_VALUE(seed: T) -> T',
        'The result of this calculation for the previous mark, or the seed for the first.',
        'PREVIOUS_VALUE(0) + SUM([Sales])',
    ),
    tableCalc(
        'INDEX() -> integer',
        'Position of the mark in the partition, starting at 1.',
        'INDEX()',
    ),
    tableCalc(
        'FIRST() -> integer',
        'Offset from the current mark to the first one (0 or less).',
        'FIRST()',
    ),
    tableCalc(
        'LAST() -> integer',
        'Offset from the current mark to the last one (0 or more).',
        'LAST()',
    ),
    tableCalc('SIZE() -> integer', 'Number of marks in the partition.', 'SIZE()'),
    tableCalc(
        'TOTAL(expression: T) -> T',
        'The aggregate recomputed over all underlying rows of the partition.',
        'SUM([Sales]) / TOTAL(SUM([Sales]))',
    ),
    tableCalc(
        'RANK(expression: number, order?: order) -> integer',
        "Competition rank (1, 2, 2, 4). Descending unless order is 'asc'.",
        'RANK(SUM([Sales]))',
    ),
    tableCalc(
        'RANK_DENSE(expression: number, order?: order) -> integer',
        'Dense rank (1, 2, 2, 3).',
        'RANK_DENSE(SUM([Sales]))',
    ),
    tableCalc(
        'RANK_MODIFIED(expression: number, order?: order) -> integer',
        'Modified competition rank (1, 3, 3, 4).',
        'RANK_MODIFIED(SUM([Sales]))',
    ),
    tableCalc(
        'RANK_UNIQUE(expression: number, order?: order) -> integer',
        'Unique rank (1, 2, 3, 4).',
        'RANK_UNIQUE(SUM([Sales]))',
    ),
    tableCalc(
        'RANK_PERCENTILE(expression: number, order?: order) -> float',
        'Percentile rank between 0 and 1. Ascending unless order is given.',
        'RANK_PERCENTILE(SUM([Sales]))',
    ),
];

const byName = new Map(functionCatalog.map((def) => [def.name, def]));

// Case-insensitive lookup
export function findFunction(name: string): FunctionDef | undefined {
    return byName.get(name.toUpperCase());
}

// Functions whose name starts with the typed text, for autocomplete
export function completeFunction(prefix: string): FunctionDef[] {
    const upper = prefix.toUpperCase();
    return functionCatalog.filter((def) => def.name.startsWith(upper));
}
