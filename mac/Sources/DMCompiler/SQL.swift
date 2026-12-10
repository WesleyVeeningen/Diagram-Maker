import DMCore
import DMSpec

// Small SQL building blocks for DuckDB (port of src/compiler/sql.ts). Every identifier is quoted
// and every value goes through `literal`, so nothing from a (possibly crafted) workbook lands in
// SQL as is (architecture.md risk R7).

public struct SqlError: Error, Equatable, Sendable, CustomStringConvertible {
    public var message: String

    public init(_ message: String) {
        self.message = message
    }

    public var description: String { message }
}

/// `"my ""quoted"" name"`. Works on UTF-16 code units, so an id with a lone surrogate is quoted
/// as the web code quotes it.
public func quoteId(_ name: JSString) -> String {
    var units: [UInt16] = [0x22]
    for unit in name.units {
        if unit == 0x22 { units.append(0x22) }
        units.append(unit)
    }
    units.append(0x22)
    return JSString(units: units).string
}

public func quoteId(_ name: String) -> String {
    quoteId(JSString(name))
}

private func isDigit(_ unit: UInt16) -> Bool { unit >= 0x30 && unit <= 0x39 }

/// `^\d{4}-\d{2}-\d{2}$`: `\d` is ASCII only in JavaScript, and `$` only matches at the very end
func isISODate(_ text: JSString) -> Bool {
    let units = text.units
    guard units.count == 10 else { return false }
    return units.enumerated().allSatisfy { index, unit in
        index == 4 || index == 7 ? unit == 0x2D : isDigit(unit)
    }
}

/// `^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$`
func isISODateTime(_ text: JSString) -> Bool {
    let units = text.units
    guard units.count >= 16 else { return false }
    let head = units[0..<16]
    let shape: [(Int, (UInt16) -> Bool)] = [
        (4, { $0 == 0x2D }), (7, { $0 == 0x2D }), (10, { $0 == 0x54 || $0 == 0x20 }),
        (13, { $0 == 0x3A }),
    ]
    for index in head.indices {
        if let rule = shape.first(where: { $0.0 == index }) {
            if !rule.1(units[index]) { return false }
        } else if !isDigit(units[index]) {
            return false
        }
    }
    var rest = units[16...]
    if rest.isEmpty { return true }
    // :ss
    guard rest.count >= 3, rest[rest.startIndex] == 0x3A,
        isDigit(rest[rest.startIndex + 1]), isDigit(rest[rest.startIndex + 2])
    else { return false }
    rest = rest.dropFirst(3)
    if rest.isEmpty { return true }
    // .fraction
    guard rest.first == 0x2E, rest.count >= 2 else { return false }
    return rest.dropFirst().allSatisfy(isDigit)
}

/// A value as a SQL literal. Pass the data type for dates, so `'2024-02-29'` becomes a DATE.
public func literal(_ value: Scalar, dataType: DataType? = nil) throws -> String {
    switch value {
    case .null: return "NULL"
    case .bool(let flag): return flag ? "TRUE" : "FALSE"
    case .number(let number):
        guard number.isFinite else { throw SqlError("Can't use \(jsString(number)) in a query") }
        return jsString(number)
    case .string(let text):
        // Dates are checked against the ISO shape, so the quotes can never be broken out of
        if dataType == .date {
            guard isISODate(text) else {
                throw SqlError("\"\(text.string)\" is not a date (yyyy-mm-dd)")
            }
            return "DATE '\(text.string)'"
        }
        if dataType == .datetime {
            guard isISODateTime(text) else {
                throw SqlError("\"\(text.string)\" is not a date and time")
            }
            // `replace('T', ' ')` replaces the first T only
            var units = text.units
            if let at = units.firstIndex(of: 0x54) { units[at] = 0x20 }
            return "TIMESTAMP '\(JSString(units: units).string)'"
        }
        return "'\(escapeQuotes(text))'"
    }
}

private func escapeQuotes(_ text: JSString) -> String {
    var units: [UInt16] = []
    for unit in text.units {
        if unit == 0x27 { units.append(0x27) }
        units.append(unit)
    }
    return JSString(units: units).string
}

/// A number as SQL. Non-finite numbers are rejected.
func numberSql(_ value: Double) throws -> String {
    try literal(.number(value))
}

/// A date part as a number, like Tableau's DATEPART. Weeks and weekdays depend on the first day
/// of the week: week 1 is the week that holds January 1st, weekday 1 is the first day of the week.
public func datePartSql(_ part: DatePart, _ expr: String, weekStart: WeekStart) -> String {
    // Days since the start of the week: 0 = the week's first day
    let dayOfWeek = weekStart == .sunday ? "dayofweek(\(expr))" : "(isodow(\(expr)) - 1)"

    switch part {
    case .weekday:
        return "(\(dayOfWeek) + 1)"
    case .week:
        let januaryFirst = "date_trunc('year', \(expr))"
        let offset =
            weekStart == .sunday ? "dayofweek(\(januaryFirst))" : "(isodow(\(januaryFirst)) - 1)"
        return "((dayofyear(\(expr)) - 1 + \(offset)) // 7 + 1)"
    default:
        return "\(part.rawValue)(\(expr))"
    }
}

/// A date cut down to the start of its year, month, ... like Tableau's DATETRUNC. Truncating a
/// date (not a datetime) to a day or longer gives a DATE back.
public func dateTruncSql(
    _ level: DateTrunc, _ expr: String, dataType: DataType, weekStart: WeekStart
) -> String {
    var sql = "date_trunc('\(level.rawValue)', \(expr))"
    // DuckDB weeks start on Monday. Shift by a day to start them on Sunday.
    if level == .week && weekStart == .sunday {
        sql = "(date_trunc('week', \(expr) + INTERVAL 1 DAY) - INTERVAL 1 DAY)"
    }

    let dayOrLonger = level != .hour && level != .minute && level != .second
    if dataType == .date && dayOrLonger { return "CAST(\(sql) AS DATE)" }
    return sql
}

/// Tableau semantics: every aggregate skips nulls, and an aggregate over only nulls is null.
/// DuckDB's aggregates already behave that way. `agg` belongs to calcs and has no SQL here.
public func aggregateSql(_ aggregation: Aggregation, _ expr: String, dataType: DataType) -> String {
    switch aggregation {
    // DuckDB sums integers into a 128-bit HUGEINT, which Arrow hands over as a decimal. A BIGINT
    // is plenty and reads back as a plain integer.
    case .sum: dataType == .integer ? "CAST(SUM(\(expr)) AS BIGINT)" : "SUM(\(expr))"
    case .avg: "AVG(\(expr))"
    case .median: "MEDIAN(\(expr))"
    case .count: "COUNT(\(expr))"
    case .countd: "COUNT(DISTINCT \(expr))"
    case .min: "MIN(\(expr))"
    case .max: "MAX(\(expr))"
    // The single value, or null when the group has several (shown as * by the renderer)
    case .attr: "CASE WHEN MIN(\(expr)) IS NOT DISTINCT FROM MAX(\(expr)) THEN MIN(\(expr)) END"
    case .stdev: "STDDEV_SAMP(\(expr))"
    case .stdevp: "STDDEV_POP(\(expr))"
    case .var: "VAR_SAMP(\(expr))"
    case .varp: "VAR_POP(\(expr))"
    case .agg:
        preconditionFailure("'agg' has no SQL of its own: it is a calc that already aggregates")
    }
}

/// Which aggregations make sense for a data type. Text, booleans and dates can be counted and
/// compared, numbers can do everything. `agg` belongs to calcs only.
public func aggregationFits(_ aggregation: Aggregation, _ dataType: DataType) -> Bool {
    if aggregation == .agg { return false }
    if dataType == .integer || dataType == .float { return true }
    return [.count, .countd, .min, .max, .attr].contains(aggregation)
}

/// The type of the values an aggregate returns
public func aggregateType(_ aggregation: Aggregation, _ dataType: DataType) -> DataType {
    switch aggregation {
    case .count, .countd: .integer
    case .avg, .median, .stdev, .stdevp, .var, .varp: .float
    default: dataType
    }
}

/// The bin of `x` (an SQL expression) for a resolved size, anchored at 0:
/// `FLOOR(x / size) * size` (port of `binSql` in src/calc/params/bins.ts)
func binSql(_ x: String, size: Double) throws -> String {
    let step = try numberSql(size)
    return "FLOOR(\(x) / \(step)) * \(step)"
}
