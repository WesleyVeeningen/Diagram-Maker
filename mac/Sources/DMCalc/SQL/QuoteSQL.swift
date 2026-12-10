import DMCore
import DMSpec

// Quoting for the calc SQL (port of src/calc/sql/quote.ts). Nothing the user typed reaches SQL as
// is: identifiers are double-quoted with "" escapes, strings single-quoted with '' escapes, dates
// checked against the ISO shape and numbers checked to be finite (architecture.md risk R7).
// DMCompiler has its own `quoteId` and `literal`; DMCalc can't import it, so these mirror them.

/// What goes wrong while turning a formula into SQL. With a span, the editor can underline the
/// part of the formula that is wrong; without one the whole formula is.
public struct CalcSqlError: Error, Equatable, Sendable, CustomStringConvertible {
    public var message: String
    public var span: Span?

    public init(_ message: String, at span: Span? = nil) {
        self.message = message
        self.span = span
    }

    public var description: String { message }
}

private func units(_ text: String) -> [UInt16] { Array(text.utf16) }

private func hasNul(_ units: [UInt16]) -> Bool { units.contains(0) }

/// `"my ""quoted"" name"`
func quoteIdentifier(_ name: JSString) throws -> String {
    if hasNul(name.units) { throw CalcSqlError("A name contains a NUL character") }
    return quoteUnits(name.units, quote: 0x22)
}

func quoteIdentifier(_ name: String) throws -> String {
    try quoteIdentifier(JSString(name))
}

/// `'it''s'`. DuckDB string literals have no backslash escapes, so `''` is the only one needed.
func stringLiteral(_ value: JSString) throws -> String {
    if hasNul(value.units) { throw CalcSqlError("Text contains a NUL character") }
    return quoteUnits(value.units, quote: 0x27)
}

func stringLiteral(_ value: String) throws -> String {
    try stringLiteral(JSString(value))
}

private func quoteUnits(_ text: [UInt16], quote: UInt16) -> String {
    var out: [UInt16] = [quote]
    out.reserveCapacity(text.count + 2)
    for unit in text {
        if unit == quote { out.append(quote) }
        out.append(unit)
    }
    out.append(quote)
    return JSString(units: out).string
}

/// Integers stay integers (DuckDB types 42 as INTEGER). Anything else is a DOUBLE, because DuckDB
/// would read 0.1 as a DECIMAL, which divides and rounds differently.
func numberLiteral(_ value: Double, isInteger: Bool) throws -> String {
    guard value.isFinite else {
        throw CalcSqlError("Can't use \(jsString(value)) in a calculation")
    }
    if isInteger && value == value.rounded() && abs(value) <= 9_007_199_254_740_991 {
        return jsString(value)
    }
    return "CAST(\(jsString(value)) AS DOUBLE)"
}

private func isDigit(_ unit: UInt16) -> Bool { unit >= 0x30 && unit <= 0x39 }

/// `^\d{4}-\d{2}-\d{2}$`
func isISODate(_ text: [UInt16]) -> Bool {
    guard text.count == 10 else { return false }
    return text.enumerated().allSatisfy { index, unit in
        index == 4 || index == 7 ? unit == 0x2D : isDigit(unit)
    }
}

/// `^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$`
func isISODateTime(_ text: [UInt16]) -> Bool {
    guard text.count >= 16 else { return false }
    for index in 0..<16 {
        let unit = text[index]
        switch index {
        case 4, 7: if unit != 0x2D { return false }
        case 10: if unit != 0x54 && unit != 0x20 { return false }
        case 13: if unit != 0x3A { return false }
        default: if !isDigit(unit) { return false }
        }
    }
    var rest = text[16...]
    if rest.isEmpty { return true }
    guard rest.count >= 3, rest[rest.startIndex] == 0x3A, isDigit(rest[rest.startIndex + 1]),
        isDigit(rest[rest.startIndex + 2])
    else { return false }
    rest = rest.dropFirst(3)
    if rest.isEmpty { return true }
    guard rest.first == 0x2E, rest.count >= 2 else { return false }
    return rest.dropFirst().allSatisfy(isDigit)
}

func dateLiteral(_ value: String, hasTime: Bool) throws -> String {
    let text = units(value)
    if hasTime {
        guard isISODateTime(text) else { throw CalcSqlError("\"\(value)\" is not a date and time") }
        // JavaScript's replace('T', ' ') changes the first T only
        var spaced = text
        if let index = spaced.firstIndex(of: 0x54) { spaced[index] = 0x20 }
        return "TIMESTAMP '\(JSString(units: spaced).string)'"
    }
    guard isISODate(text) else { throw CalcSqlError("\"\(value)\" is not a date (yyyy-mm-dd)") }
    return "DATE '\(value)'"
}

/// `JSON.stringify` of a scalar, for the error message
private func jsonText(_ value: Scalar) -> String {
    switch value {
    case .null: return "null"
    case .bool(let flag): return flag ? "true" : "false"
    case .number(let number): return number.isFinite ? jsString(number) : "null"
    case .string(let text):
        var out = "\""
        for scalar in text.string.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if scalar.value < 0x20 {
                    out += "\\u" + String(format4(scalar.value))
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        return out + "\""
    }
}

private func format4(_ value: UInt32) -> String {
    let hex = String(value, radix: 16)
    return String(repeating: "0", count: max(0, 4 - hex.count)) + hex
}

/// A parameter's current value, typed by the parameter
func scalarLiteral(_ value: Scalar, dataType: DataType) throws -> String {
    switch (value, dataType) {
    case (.null, _):
        return "CAST(NULL AS \(sqlType(dataType)))"
    case (.bool(let flag), .boolean):
        return flag ? "TRUE" : "FALSE"
    case (.number(let number), .integer) where number == number.rounded() && number.isFinite:
        return try numberLiteral(number, isInteger: true)
    case (.number(let number), .float):
        return try numberLiteral(number, isInteger: false)
    case (.string(let text), .string):
        return try stringLiteral(text)
    case (.string(let text), .date), (.string(let text), .datetime):
        // A datetime parameter may hold a plain date; a date one may not hold a time
        if dataType == .datetime && isISODate(text.units) {
            return try dateLiteral(text.string, hasTime: false)
        }
        return try dateLiteral(text.string, hasTime: dataType == .datetime)
    default:
        throw CalcSqlError(
            "The value \(jsonText(value)) is not a \(dataType.rawValue)")
    }
}

func sqlType(_ dataType: DataType) -> String {
    switch dataType {
    case .string: "VARCHAR"
    case .integer: "BIGINT"
    case .float: "DOUBLE"
    case .boolean: "BOOLEAN"
    case .date: "DATE"
    case .datetime: "TIMESTAMP"
    }
}

/// `try()`: NULL instead of an error, so one bad row can't fail the whole view. DuckDB refuses
/// aggregates inside `try()`, so an aggregate-level expression goes without it (and a bad value
/// there still fails the query).
func guardSql(_ sql: String, _ level: Level) -> String {
    level == .aggregate ? sql : "try(\(sql))"
}
