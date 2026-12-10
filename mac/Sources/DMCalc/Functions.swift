// The function catalog (port of src/calc/functions.ts): every function the calc language
// knows, with its signatures, level rule, return type rule and docs. The checker uses it to type
// calls and the calc editor uses it for autocomplete and hover help. List from
// docs/recon/calculations.md §1.4.
//
// The entries are in the web's order and use its signature labels, so the catalog golden
// (CatalogTests) compares them one to one.

public enum FunctionCategory: String, Hashable, Sendable {
    case number, string, date, conversion, logical, aggregate, tableCalc
}

/// What a call does to the aggregation level (calculations.md §2.1)
/// - row: works per value, takes the level of its arguments
/// - aggregate: turns row values into one value per mark
/// - tableCalc: runs on aggregated marks after the query
public enum FunctionLevel: String, Hashable, Sendable {
    case row, aggregate, tableCalc
}

/// What an argument accepts:
/// - number, string, boolean, date: that type (number = integer or float, date = date or datetime)
/// - any: every type
/// - T: any type, but all T arguments must share it
/// - N: a number; all N arguments together decide integer or float
/// - D: a date; all D arguments together decide date or datetime
/// - datepart, order: a string, and when it is a literal it must be one of the allowed words
public enum ParamType: String, Hashable, Sendable {
    case number, string, boolean, date, any
    case t = "T"
    case n = "N"
    case d = "D"
    case datepart, order
}

/// Return type: a fixed type, or the type the T, N or D arguments settled on
public enum ReturnType: String, Hashable, Sendable {
    case string, integer, float, boolean, date, datetime
    case t = "T"
    case n = "N"
    case d = "D"
}

public struct FunctionParam: Hashable, Sendable {
    public var name: String
    public var type: ParamType
    public var optional: Bool
}

public struct FunctionSignature: Hashable, Sendable {
    /// As shown in autocomplete: `LEFT(string: string, count: number) -> string`
    public var label: String
    public var params: [FunctionParam]
    public var returns: ReturnType
    public var level: FunctionLevel

    /// The fewest and the most arguments this signature takes
    let argumentRange: ClosedRange<Int>

    init(label: String, params: [FunctionParam], returns: ReturnType, level: FunctionLevel) {
        self.label = label
        self.params = params
        self.returns = returns
        self.level = level
        argumentRange = params.filter { !$0.optional }.count...params.count
    }
}

public struct FunctionDef: Hashable, Sendable {
    public var name: String
    public var category: FunctionCategory
    public var signatures: [FunctionSignature]
    public var description: String
    public var example: String

    /// Signatures are written as `("NAME(a: number, b?: string) -> float", level)`. A `?` after
    /// the parameter name makes it optional. A badly written label is a programmer mistake in
    /// this file, so it traps (the catalog test would catch it at once).
    fileprivate init(
        _ category: FunctionCategory, _ signatures: [(label: String, level: FunctionLevel)],
        _ description: String, _ example: String
    ) {
        let parsed = signatures.map { parseSignature($0.label, level: $0.level) }
        let first = parsed[0].label
        self.name = String(first[..<first.firstIndex(of: "(")!])
        self.category = category
        self.signatures = parsed
        self.description = description
        self.example = example
    }
}

/// Allowed words for the `datepart` and `order` parameter types
public let datePartWords = [
    "year", "quarter", "month", "dayofyear", "day", "weekday", "week", "hour", "minute", "second",
    "iso-year", "iso-quarter", "iso-week", "iso-weekday",
]
public let sortOrderWords = ["asc", "desc"]

/// Reads a signature written as `NAME(a: number, b?: string) -> float`
func parseSignature(_ label: String, level: FunctionLevel) -> FunctionSignature {
    guard let open = label.firstIndex(of: "("),
        let close = label.range(of: ") -> ", options: .backwards),
        let returns = ReturnType(rawValue: String(label[close.upperBound...]))
    else { fatalError("Bad function signature: \(label)") }

    var params: [FunctionParam] = []
    let paramText = label[label.index(after: open)..<close.lowerBound]
    if !paramText.allSatisfy(\.isWhitespace) {
        for part in paramText.split(separator: ",", omittingEmptySubsequences: false) {
            let pieces = part.split(separator: ":", omittingEmptySubsequences: false)
            guard pieces.count == 2,
                let type = ParamType(rawValue: pieces[1].trimmingSpaces)
            else { fatalError("Bad parameter \"\(part)\" in: \(label)") }
            var name = pieces[0].trimmingSpaces
            let optional = name.hasSuffix("?")
            if optional { name.removeLast() }
            params.append(FunctionParam(name: name, type: type, optional: optional))
        }
    }
    return FunctionSignature(label: label, params: params, returns: returns, level: level)
}

extension StringProtocol {
    fileprivate var trimmingSpaces: String {
        String(drop(while: { $0 == " " }).reversed().drop(while: { $0 == " " }).reversed())
    }
}

public let functionCatalog: [FunctionDef] = [

    // number
    FunctionDef(
        .number, [("ABS(number: N) -> N", .row)], "Absolute value of a number.", "ABS(-7) = 7"),
    FunctionDef(
        .number, [("ACOS(number: number) -> float", .row)], "Arc cosine, in radians.", "ACOS(1) = 0"
    ),
    FunctionDef(
        .number, [("ASIN(number: number) -> float", .row)], "Arc sine, in radians.", "ASIN(0) = 0"),
    FunctionDef(
        .number, [("ATAN(number: number) -> float", .row)], "Arc tangent, in radians.",
        "ATAN(0) = 0"),
    FunctionDef(
        .number, [("ATAN2(y: number, x: number) -> float", .row)],
        "Angle in radians between the x axis and the point (x, y).", "ROUND(ATAN2(1, 1), 3) = 0.785"
    ),
    FunctionDef(
        .number, [("CEILING(number: number) -> integer", .row)],
        "Rounds up to the nearest integer.", "CEILING(2.1) = 3"),
    FunctionDef(
        .number, [("COS(angle: number) -> float", .row)], "Cosine of an angle in radians.",
        "COS(0) = 1"),
    FunctionDef(
        .number, [("COT(angle: number) -> float", .row)], "Cotangent of an angle in radians.",
        "COT(PI()/4) = 1"),
    FunctionDef(
        .number, [("DEGREES(angle: number) -> float", .row)], "Converts radians to degrees.",
        "DEGREES(PI()) = 180"),
    FunctionDef(
        .number, [("DIV(dividend: number, divisor: number) -> integer", .row)],
        "Integer division: the whole part of dividend / divisor.", "DIV(7, 2) = 3"),
    FunctionDef(
        .number, [("EXP(number: number) -> float", .row)], "e raised to the given power.",
        "ROUND(EXP(1), 3) = 2.718"),
    FunctionDef(
        .number, [("FLOOR(number: number) -> integer", .row)],
        "Rounds down to the nearest integer.", "FLOOR(2.9) = 2"),
    FunctionDef(
        .number, [("LN(number: number) -> float", .row)], "Natural logarithm.", "LN(EXP(2)) = 2"),
    FunctionDef(
        .number, [("LOG(number: number, base?: number) -> float", .row)],
        "Logarithm, base 10 unless a base is given.", "LOG(1000) = 3"),
    FunctionDef(.number, [("PI() -> float", .row)], "The constant pi.", "ROUND(PI(), 5) = 3.14159"),
    FunctionDef(
        .number, [("POWER(number: number, power: number) -> float", .row)],
        "Raises a number to a power. Same as number ^ power.", "POWER(2, 10) = 1024"),
    FunctionDef(
        .number, [("RADIANS(angle: number) -> float", .row)], "Converts degrees to radians.",
        "RADIANS(180) = PI()"),
    FunctionDef(
        .number, [("ROUND(number: N, decimals?: number) -> N", .row)],
        "Rounds to the given number of decimals (0 by default).", "ROUND(3.14159, 2) = 3.14"),
    FunctionDef(
        .number, [("SIGN(number: number) -> integer", .row)], "Returns -1, 0 or 1.", "SIGN(-4) = -1"
    ),
    FunctionDef(
        .number, [("SIN(angle: number) -> float", .row)], "Sine of an angle in radians.",
        "SIN(0) = 0"),
    FunctionDef(.number, [("SQRT(number: number) -> float", .row)], "Square root.", "SQRT(16) = 4"),
    FunctionDef(
        .number, [("SQUARE(number: N) -> N", .row)], "A number times itself.", "SQUARE(5) = 25"),
    FunctionDef(
        .number, [("TAN(angle: number) -> float", .row)], "Tangent of an angle in radians.",
        "TAN(0) = 0"),
    FunctionDef(
        .number, [("ZN(expression: N) -> N", .row)], "Returns the value, or 0 when it is NULL.",
        "ZN([Profit])"),

    // string
    FunctionDef(
        .string, [("ASCII(string: string) -> integer", .row)], "Code of the first character.",
        "ASCII('A') = 65"),
    FunctionDef(
        .string, [("CHAR(code: number) -> string", .row)], "The character with the given code.",
        "CHAR(65) = 'A'"),
    FunctionDef(
        .string, [("CONTAINS(string: string, substring: string) -> boolean", .row)],
        "True when the string contains the substring.", "CONTAINS([Product], 'Chair')"),
    FunctionDef(
        .string, [("ENDSWITH(string: string, substring: string) -> boolean", .row)],
        "True when the string ends with the substring.", "ENDSWITH([City], 'ville')"),
    FunctionDef(
        .string, [("FIND(string: string, substring: string, start?: number) -> integer", .row)],
        "Position (1-based) of the substring, or 0 when it is not found.",
        "FIND('Calculation', 'cul') = 4"),
    FunctionDef(
        .string,
        [("FINDNTH(string: string, substring: string, occurrence: number) -> integer", .row)],
        "Position of the nth occurrence of the substring.", "FINDNTH('a-b-c', '-', 2) = 4"),
    FunctionDef(
        .string, [("LEFT(string: string, count: number) -> string", .row)],
        "The first count characters.", "LEFT('Furniture', 3) = 'Fur'"),
    FunctionDef(
        .string, [("LEN(string: string) -> integer", .row)], "Number of characters.",
        "LEN('East') = 4"),
    FunctionDef(
        .string, [("LOWER(string: string) -> string", .row)], "Lower-case copy.",
        "LOWER('East') = 'east'"),
    FunctionDef(
        .string, [("LTRIM(string: string) -> string", .row)], "Removes leading spaces.",
        "LTRIM('  a') = 'a'"),
    FunctionDef(
        .string, [("MID(string: string, start: number, length?: number) -> string", .row)],
        "Characters from a 1-based start position, optionally limited to a length.",
        "MID('Furniture', 4, 3) = 'nit'"),
    FunctionDef(
        .string, [("PROPER(string: string) -> string", .row)],
        "Capitalizes the first letter of every word.", "PROPER('new york') = 'New York'"),
    FunctionDef(
        .string,
        [("REPLACE(string: string, substring: string, replacement: string) -> string", .row)],
        "Replaces every occurrence of the substring.", "REPLACE('a-b', '-', '+') = 'a+b'"),
    FunctionDef(
        .string, [("RIGHT(string: string, count: number) -> string", .row)],
        "The last count characters.", "RIGHT('Furniture', 3) = 'ure'"),
    FunctionDef(
        .string, [("RTRIM(string: string) -> string", .row)], "Removes trailing spaces.",
        "RTRIM('a  ') = 'a'"),
    FunctionDef(
        .string, [("SPACE(count: number) -> string", .row)], "A string of count spaces.",
        "SPACE(2) = '  '"),
    FunctionDef(
        .string, [("SPLIT(string: string, delimiter: string, token: number) -> string", .row)],
        "The nth piece between delimiters. A negative token counts from the end.",
        "SPLIT('a-b-c', '-', 2) = 'b'"),
    FunctionDef(
        .string, [("STARTSWITH(string: string, substring: string) -> boolean", .row)],
        "True when the string starts with the substring.", "STARTSWITH([State], 'New')"),
    FunctionDef(
        .string, [("TRIM(string: string) -> string", .row)], "Removes leading and trailing spaces.",
        "TRIM('  a  ') = 'a'"),
    FunctionDef(
        .string, [("UPPER(string: string) -> string", .row)], "Upper-case copy.",
        "UPPER('East') = 'EAST'"),
    FunctionDef(
        .string, [("REGEXP_EXTRACT(string: string, pattern: string) -> string", .row)],
        "The part of the string matched by the first capture group.",
        "REGEXP_EXTRACT('abc 123', '(\\d+)') = '123'"),
    FunctionDef(
        .string,
        [("REGEXP_EXTRACT_NTH(string: string, pattern: string, index: number) -> string", .row)],
        "The part of the string matched by the nth capture group.",
        "REGEXP_EXTRACT_NTH('ab12', '([a-z]+)(\\d+)', 2) = '12'"),
    FunctionDef(
        .string, [("REGEXP_MATCH(string: string, pattern: string) -> boolean", .row)],
        "True when the pattern matches part of the string.", "REGEXP_MATCH([Product], '^Chair')"),
    FunctionDef(
        .string,
        [("REGEXP_REPLACE(string: string, pattern: string, replacement: string) -> string", .row)],
        "Replaces every match of the pattern.", "REGEXP_REPLACE('a1b2', '\\d', '') = 'ab'"),

    // date
    FunctionDef(
        .date, [("DATEADD(date_part: datepart, interval: number, date: D) -> D", .row)],
        "Adds a number of date parts to a date.", "DATEADD('month', 3, #2024-01-31#)"),
    FunctionDef(
        .date,
        [
            (
                "DATEDIFF(date_part: datepart, start: date, end: date, week_start?: string) -> integer",
                .row
            )
        ], "Number of date part boundaries between two dates.",
        "DATEDIFF('year', #2023-12-31#, #2024-01-01#) = 1"),
    FunctionDef(
        .date, [("DATENAME(date_part: datepart, date: date, week_start?: string) -> string", .row)],
        "Name of the date part, as a string.", "DATENAME('month', #2024-03-01#) = 'March'"),
    FunctionDef(
        .date, [("DATEPARSE(format: string, string: string) -> datetime", .row)],
        "Reads a string as a date using a format.", "DATEPARSE('dd.MM.yyyy', '31.01.2024')"),
    FunctionDef(
        .date,
        [("DATEPART(date_part: datepart, date: date, week_start?: string) -> integer", .row)],
        "Value of the date part, as an integer.", "DATEPART('quarter', #2024-05-01#) = 2"),
    FunctionDef(
        .date, [("DATETRUNC(date_part: datepart, date: D, week_start?: string) -> D", .row)],
        "Truncates the date to the start of the date part.",
        "DATETRUNC('month', #2024-05-17#) = #2024-05-01#"),
    FunctionDef(
        .date, [("DAY(date: date) -> integer", .row)], "Day of the month.", "DAY(#2024-05-17#) = 17"
    ),
    FunctionDef(
        .date, [("ISDATE(string: string) -> boolean", .row)],
        "True when the string is a valid date.", "ISDATE('2024-02-30') = FALSE"),
    FunctionDef(
        .date, [("MAKEDATE(year: number, month: number, day: number) -> date", .row)],
        "Builds a date from its parts.", "MAKEDATE(2024, 1, 31)"),
    FunctionDef(
        .date, [("MAKEDATETIME(date: date, time: date) -> datetime", .row)],
        "Combines a date and a time.", "MAKEDATETIME(#2024-01-31#, #2024-01-01 13:45:00#)"),
    FunctionDef(
        .date, [("MAKETIME(hour: number, minute: number, second: number) -> datetime", .row)],
        "Builds a time from its parts.", "MAKETIME(13, 45, 0)"),
    FunctionDef(
        .date, [("MONTH(date: date) -> integer", .row)], "Month number, 1 to 12.",
        "MONTH(#2024-05-17#) = 5"),
    FunctionDef(.date, [("NOW() -> datetime", .row)], "The current date and time.", "NOW()"),
    FunctionDef(
        .date, [("QUARTER(date: date) -> integer", .row)], "Quarter number, 1 to 4.",
        "QUARTER(#2024-05-17#) = 2"),
    FunctionDef(.date, [("TODAY() -> date", .row)], "The current date.", "TODAY()"),
    FunctionDef(
        .date, [("WEEK(date: date) -> integer", .row)], "Week number of the year.",
        "WEEK(#2024-01-10#) = 2"),
    FunctionDef(
        .date, [("YEAR(date: date) -> integer", .row)], "The year.", "YEAR(#2024-05-17#) = 2024"),
    FunctionDef(
        .date, [("ISOYEAR(date: date) -> integer", .row)], "ISO 8601 week-numbering year.",
        "ISOYEAR(#2024-12-30#) = 2025"),
    FunctionDef(
        .date, [("ISOQUARTER(date: date) -> integer", .row)], "ISO 8601 quarter.",
        "ISOQUARTER(#2024-05-17#) = 2"),
    FunctionDef(
        .date, [("ISOWEEK(date: date) -> integer", .row)], "ISO 8601 week number.",
        "ISOWEEK(#2024-12-30#) = 1"),
    FunctionDef(
        .date, [("ISOWEEKDAY(date: date) -> integer", .row)], "ISO 8601 weekday, Monday = 1.",
        "ISOWEEKDAY(#2024-05-17#) = 5"),

    // conversion
    FunctionDef(
        .conversion, [("STR(expression: any) -> string", .row)], "Converts a value to a string.",
        "STR(42) = \"42\""),
    FunctionDef(
        .conversion, [("INT(expression: any) -> integer", .row)],
        "Converts a value to an integer, truncating toward zero.", "INT(-2.7) = -2"),
    FunctionDef(
        .conversion, [("FLOAT(expression: any) -> float", .row)], "Converts a value to a float.",
        "FLOAT('3.5') = 3.5"),
    FunctionDef(
        .conversion, [("DATE(expression: any) -> date", .row)], "Converts a value to a date.",
        "DATE('2024-01-31')"),
    FunctionDef(
        .conversion, [("DATETIME(expression: any) -> datetime", .row)],
        "Converts a value to a datetime.", "DATETIME('2024-01-31 13:45:00')"),

    // logical
    FunctionDef(
        .logical, [("IIF(test: boolean, then: T, else: T, unknown?: T) -> T", .row)],
        "Returns then when the test is true, else when false, and unknown (or NULL) when the test is NULL.",
        "IIF([Profit] > 0, 'Profit', 'Loss')"),
    FunctionDef(
        .logical, [("IFNULL(expression: T, fallback: T) -> T", .row)],
        "Returns the value, or the fallback when it is NULL.", "IFNULL([Discount], 0)"),
    FunctionDef(
        .logical, [("ISNULL(expression: any) -> boolean", .row)], "True when the value is NULL.",
        "ISNULL([Ship Date])"),

    // aggregate
    FunctionDef(
        .aggregate, [("MIN(expression: T) -> T", .aggregate), ("MIN(a: T, b: T) -> T", .row)],
        "Smallest value over the rows of a mark, or the smaller of two values.", "MIN([Order Date])"
    ),
    FunctionDef(
        .aggregate, [("MAX(expression: T) -> T", .aggregate), ("MAX(a: T, b: T) -> T", .row)],
        "Largest value over the rows of a mark, or the larger of two values.", "MAX([Order Date])"),
    FunctionDef(
        .aggregate, [("SUM(expression: N) -> N", .aggregate)],
        "Sum of the values. NULLs are skipped.", "SUM([Sales])"),
    FunctionDef(
        .aggregate, [("AVG(expression: number) -> float", .aggregate)],
        "Average of the values. NULLs are skipped.", "AVG([Discount])"),
    FunctionDef(
        .aggregate, [("COUNT(expression: any) -> integer", .aggregate)],
        "Number of non-NULL values.", "COUNT([Order ID])"),
    FunctionDef(
        .aggregate, [("COUNTD(expression: any) -> integer", .aggregate)],
        "Number of distinct non-NULL values.", "COUNTD([Customer Name])"),
    FunctionDef(
        .aggregate, [("ATTR(expression: T) -> T", .aggregate)],
        "The value when every row of the mark has the same one, otherwise * (mixed).",
        "ATTR([Region])"),
    FunctionDef(
        .aggregate, [("MEDIAN(expression: number) -> float", .aggregate)], "Median of the values.",
        "MEDIAN([Sales])"),
    FunctionDef(
        .aggregate, [("PERCENTILE(expression: number, percentile: number) -> float", .aggregate)],
        "The value at a percentile between 0 and 1.", "PERCENTILE([Sales], 0.9)"),
    FunctionDef(
        .aggregate, [("STDEV(expression: number) -> float", .aggregate)],
        "Sample standard deviation.", "STDEV([Sales])"),
    FunctionDef(
        .aggregate, [("STDEVP(expression: number) -> float", .aggregate)],
        "Population standard deviation.", "STDEVP([Sales])"),
    FunctionDef(
        .aggregate, [("VAR(expression: number) -> float", .aggregate)], "Sample variance.",
        "VAR([Sales])"),
    FunctionDef(
        .aggregate, [("VARP(expression: number) -> float", .aggregate)], "Population variance.",
        "VARP([Sales])"),
    FunctionDef(
        .aggregate, [("CORR(a: number, b: number) -> float", .aggregate)],
        "Pearson correlation of two expressions.", "CORR([Sales], [Profit])"),
    FunctionDef(
        .aggregate, [("COVAR(a: number, b: number) -> float", .aggregate)], "Sample covariance.",
        "COVAR([Sales], [Profit])"),
    FunctionDef(
        .aggregate, [("COVARP(a: number, b: number) -> float", .aggregate)],
        "Population covariance.", "COVARP([Sales], [Profit])"),

    // tableCalc
    FunctionDef(
        .tableCalc, [("RUNNING_SUM(expression: N) -> N", .tableCalc)],
        "Running total from the first mark of the partition.", "RUNNING_SUM(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RUNNING_AVG(expression: number) -> float", .tableCalc)], "Running average.",
        "RUNNING_AVG(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RUNNING_COUNT(expression: any) -> integer", .tableCalc)],
        "Running count of non-NULL values.", "RUNNING_COUNT(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RUNNING_MIN(expression: T) -> T", .tableCalc)], "Running minimum.",
        "RUNNING_MIN(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RUNNING_MAX(expression: T) -> T", .tableCalc)], "Running maximum.",
        "RUNNING_MAX(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("WINDOW_SUM(expression: N, start?: number, end?: number) -> N", .tableCalc)],
        "Sum over a window of marks. Offsets are relative to the current mark; the default is the whole partition.",
        "WINDOW_SUM(SUM([Sales]), -2, 0)"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_AVG(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Average over a window of marks.", "WINDOW_AVG(SUM([Sales]), -2, 0)"),
    FunctionDef(
        .tableCalc, [("WINDOW_MIN(expression: T, start?: number, end?: number) -> T", .tableCalc)],
        "Minimum over a window of marks.", "WINDOW_MIN(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("WINDOW_MAX(expression: T, start?: number, end?: number) -> T", .tableCalc)],
        "Maximum over a window of marks.", "WINDOW_MAX(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_COUNT(expression: any, start?: number, end?: number) -> integer", .tableCalc)],
        "Count of non-NULL values over a window of marks.", "WINDOW_COUNT(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_MEDIAN(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Median over a window of marks.", "WINDOW_MEDIAN(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [
            (
                "WINDOW_PERCENTILE(expression: number, percentile: number, start?: number, end?: number) -> float",
                .tableCalc
            )
        ], "Percentile over a window of marks.", "WINDOW_PERCENTILE(SUM([Sales]), 0.9)"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_STDEV(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Sample standard deviation over a window.", "WINDOW_STDEV(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_STDEVP(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Population standard deviation over a window.", "WINDOW_STDEVP(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_VAR(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Sample variance over a window.", "WINDOW_VAR(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_VARP(expression: number, start?: number, end?: number) -> float", .tableCalc)],
        "Population variance over a window.", "WINDOW_VARP(SUM([Sales]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_CORR(a: number, b: number, start?: number, end?: number) -> float", .tableCalc)],
        "Correlation over a window of marks.", "WINDOW_CORR(SUM([Sales]), SUM([Profit]))"),
    FunctionDef(
        .tableCalc,
        [("WINDOW_COVAR(a: number, b: number, start?: number, end?: number) -> float", .tableCalc)],
        "Sample covariance over a window of marks.", "WINDOW_COVAR(SUM([Sales]), SUM([Profit]))"),
    FunctionDef(
        .tableCalc,
        [
            (
                "WINDOW_COVARP(a: number, b: number, start?: number, end?: number) -> float",
                .tableCalc
            )
        ], "Population covariance over a window of marks.",
        "WINDOW_COVARP(SUM([Sales]), SUM([Profit]))"),
    FunctionDef(
        .tableCalc, [("LOOKUP(expression: T, offset: number) -> T", .tableCalc)],
        "The value of the mark at an offset from the current one, or NULL past the edge.",
        "LOOKUP(SUM([Sales]), -1)"),
    FunctionDef(
        .tableCalc, [("PREVIOUS_VALUE(seed: T) -> T", .tableCalc)],
        "The result of this calculation for the previous mark, or the seed for the first.",
        "PREVIOUS_VALUE(0) + SUM([Sales])"),
    FunctionDef(
        .tableCalc, [("INDEX() -> integer", .tableCalc)],
        "Position of the mark in the partition, starting at 1.", "INDEX()"),
    FunctionDef(
        .tableCalc, [("FIRST() -> integer", .tableCalc)],
        "Offset from the current mark to the first one (0 or less).", "FIRST()"),
    FunctionDef(
        .tableCalc, [("LAST() -> integer", .tableCalc)],
        "Offset from the current mark to the last one (0 or more).", "LAST()"),
    FunctionDef(
        .tableCalc, [("SIZE() -> integer", .tableCalc)], "Number of marks in the partition.",
        "SIZE()"),
    FunctionDef(
        .tableCalc, [("TOTAL(expression: T) -> T", .tableCalc)],
        "The aggregate recomputed over all underlying rows of the partition.",
        "SUM([Sales]) / TOTAL(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RANK(expression: number, order?: order) -> integer", .tableCalc)],
        "Competition rank (1, 2, 2, 4). Descending unless order is 'asc'.", "RANK(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RANK_DENSE(expression: number, order?: order) -> integer", .tableCalc)],
        "Dense rank (1, 2, 2, 3).", "RANK_DENSE(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RANK_MODIFIED(expression: number, order?: order) -> integer", .tableCalc)],
        "Modified competition rank (1, 3, 3, 4).", "RANK_MODIFIED(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RANK_UNIQUE(expression: number, order?: order) -> integer", .tableCalc)],
        "Unique rank (1, 2, 3, 4).", "RANK_UNIQUE(SUM([Sales]))"),
    FunctionDef(
        .tableCalc, [("RANK_PERCENTILE(expression: number, order?: order) -> float", .tableCalc)],
        "Percentile rank between 0 and 1. Ascending unless order is given.",
        "RANK_PERCENTILE(SUM([Sales]))"),
]

private let functionsByName: [String: FunctionDef] = Dictionary(
    uniqueKeysWithValues: functionCatalog.map { ($0.name, $0) })

/// Case-insensitive lookup
public func findFunction(_ name: String) -> FunctionDef? {
    functionsByName[name.uppercased()]
}

/// Lookup of a name that is already upper case, like the parser's call names
func findFunction(upperCased name: String) -> FunctionDef? {
    functionsByName[name]
}

/// Functions whose name starts with the typed text, for autocomplete
public func completeFunction(_ prefix: String) -> [FunctionDef] {
    let upper = prefix.uppercased()
    return functionCatalog.filter { $0.name.hasPrefix(upper) }
}
