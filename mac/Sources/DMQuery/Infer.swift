import DMCore
import DMSpec
import Foundation

// Field inference: DuckDB column types plus a sample of rows -> the four field properties
// (port of src/data/infer.ts; docs/recon/data-and-fields.md §4 and §6). Pure, no DuckDB needed.
//
// The rules, like Tableau:
// - Numbers become continuous SUM measures. Text, dates and booleans become discrete
//   dimensions. ID-like numbers stay measures until the user changes them (§6.7).
// - A text column whose values are (nearly) all numbers, dates or booleans gets that type.
//   Values that don't fit become null, like Tableau does with mixed columns (§4.1).
// - Column names that look geographic get a geographic role. Latitude and longitude
//   default to AVG, and a numeric postcode is a dimension, not something to add up.

public struct ColumnInfo: Hashable, Sendable {
    public var name: String
    public var sqlType: String

    public init(name: String, sqlType: String) {
        self.name = name
        self.sqlType = sqlType
    }
}

/// Share of the non-null sample values a type must cover to win in a text column
public let mixedTypeShare = 0.9

/// The data type a DuckDB column has as is, or nil when we can only show it as text (TIME,
/// INTERVAL, UUID, BLOB, lists, structs). Those get cast to VARCHAR in the view.
public func naturalDataType(_ sqlType: String) -> DataType? {
    let type = sqlType.uppercased()
    let integers: Set = [
        "TINYINT", "SMALLINT", "INTEGER", "BIGINT", "HUGEINT", "UTINYINT", "USMALLINT",
        "UINTEGER", "UBIGINT", "UHUGEINT", "INT", "INT1", "INT2", "INT4", "INT8", "LONG", "SHORT",
    ]
    if integers.contains(type) { return .integer }
    let base = type.split(separator: "(", maxSplits: 1, omittingEmptySubsequences: false)
    let floats: Set = ["DOUBLE", "FLOAT", "FLOAT4", "FLOAT8", "REAL", "DECIMAL", "NUMERIC"]
    // `DECIMAL(18,3)`: the name, then a parenthesis that closes the string
    if floats.contains(String(base[0])), base.count == 1 || type.hasSuffix(")") { return .float }
    if type == "BOOLEAN" || type == "BOOL" { return .boolean }
    if type == "DATE" { return .date }
    if type.hasPrefix("TIMESTAMP") || type == "DATETIME" { return .datetime }
    if type == "VARCHAR" || type.hasPrefix("VARCHAR(") || type == "TEXT" { return .string }
    return nil
}

// MARK: Reading text values

/// What one text value looks like
public enum TextClass: Hashable, Sendable {
    case integer, float, boolean, date, datetime, string, null

    var dataType: DataType? {
        switch self {
        case .integer: .integer
        case .float: .float
        case .boolean: .boolean
        case .date: .date
        case .datetime: .datetime
        case .string: .string
        case .null: nil
        }
    }
}

private func isLeapYear(_ year: Int) -> Bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

private func isRealDate(_ year: Int, _ month: Int, _ day: Int) -> Bool {
    let daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1]
}

/// JavaScript's `\s` and `String.prototype.trim`: white space, line terminators and the BOM
private func isJavaScriptSpace(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F,
        0x3000, 0xFEFF:
        true
    default: false
    }
}

private func trimmedBytes(_ value: String) -> [UInt8] {
    var scalars = Substring(value).unicodeScalars[...]
    while let first = scalars.first, isJavaScriptSpace(first) { scalars.removeFirst() }
    while let last = scalars.last, isJavaScriptSpace(last) { scalars.removeLast() }
    return Array(String(String.UnicodeScalarView(scalars)).utf8)
}

private func isDigit(_ byte: UInt8) -> Bool { byte >= 0x30 && byte <= 0x39 }

/// Reads `count` ASCII digits at `index` as a number, or nil
private func digits(_ text: [UInt8], at index: Int, count: Int) -> Int? {
    guard index + count <= text.count else { return nil }
    var value = 0
    for byte in text[index..<(index + count)] {
        guard isDigit(byte) else { return nil }
        value = value * 10 + Int(byte - 0x30)
    }
    return value
}

private func isSign(_ byte: UInt8) -> Bool { byte == 0x2B || byte == 0x2D }

/// `^[+-]?(?:0|[1-9]\d{0,17})$`. No leading zeros: "00123" is a code, and reading it as 123
/// loses information.
private func isInteger(_ text: [UInt8]) -> Bool {
    var rest = text[...]
    if let first = rest.first, isSign(first) { rest = rest.dropFirst() }
    guard let first = rest.first, rest.allSatisfy(isDigit) else { return false }
    return first == 0x30 ? rest.count == 1 : rest.count <= 18
}

/// `^[+-]?\d+$`
private func isDigitsOnly(_ text: [UInt8]) -> Bool {
    var rest = text[...]
    if let first = rest.first, isSign(first) { rest = rest.dropFirst() }
    return !rest.isEmpty && rest.allSatisfy(isDigit)
}

/// `^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$`
private func isFloat(_ text: [UInt8]) -> Bool {
    var index = 0
    func peek() -> UInt8? { index < text.count ? text[index] : nil }
    func skipDigits() -> Int {
        let start = index
        while let byte = peek(), isDigit(byte) { index += 1 }
        return index - start
    }
    if let byte = peek(), isSign(byte) { index += 1 }
    if peek() == 0x2E {
        // `.\d+`
        index += 1
        guard skipDigits() > 0 else { return false }
    } else {
        // `0` or `[1-9]\d*`, then an optional fraction
        guard let first = peek(), isDigit(first) else { return false }
        index += 1
        if first != 0x30 { _ = skipDigits() }
        if peek() == 0x2E {
            index += 1
            _ = skipDigits()
        }
    }
    if let byte = peek(), byte == 0x65 || byte == 0x45 {
        index += 1
        if let sign = peek(), isSign(sign) { index += 1 }
        guard skipDigits() > 0 else { return false }
    }
    return index == text.count
}

private func isBoolean(_ text: [UInt8]) -> Bool {
    let lower = text.map { $0 >= 0x41 && $0 <= 0x5A ? $0 + 32 : $0 }
    return lower == Array("true".utf8) || lower == Array("false".utf8)
}

/// What one text value looks like. Only the formats DuckDB's `TRY_CAST` reads the same way:
/// `yyyy-mm-dd` and `yyyy-mm-dd hh:mm[:ss[.fraction]]`.
public func classifyText(_ value: String) -> TextClass {
    let text = trimmedBytes(value)
    if text.isEmpty { return .null }
    if isInteger(text) { return .integer }
    // Digits only but too long for BIGINT: an account or card number, not an amount
    if isDigitsOnly(text) { return .string }
    if isFloat(text) { return .float }
    if isBoolean(text) { return .boolean }

    guard text.count >= 10, text[4] == 0x2D, text[7] == 0x2D,
        let year = digits(text, at: 0, count: 4), let month = digits(text, at: 5, count: 2),
        let day = digits(text, at: 8, count: 2)
    else { return .string }
    if text.count == 10 { return isRealDate(year, month, day) ? .date : .string }

    // `[ T]hh:mm`, then optionally `:ss` and `.digits`
    guard text.count >= 16, text[10] == 0x20 || text[10] == 0x54, text[13] == 0x3A,
        let hour = digits(text, at: 11, count: 2), let minute = digits(text, at: 14, count: 2)
    else { return .string }
    var second = 0
    var end = 16
    if text.count > 16 {
        guard text.count >= 19, text[16] == 0x3A, let value = digits(text, at: 17, count: 2)
        else { return .string }
        second = value
        end = 19
        if text.count > 19 {
            guard text[19] == 0x2E, text.count > 20, text[20...].allSatisfy(isDigit) else {
                return .string
            }
            end = text.count
        }
    }
    guard end == text.count else { return .string }
    let validTime = hour < 24 && minute < 60 && second < 60
    return isRealDate(year, month, day) && validTime ? .datetime : .string
}

/// The type of a text column from a sample of its values
public func inferTextType(_ values: [String?]) -> DataType {
    var counts: [TextClass: Int] = [:]
    var nonNull = 0
    for value in values {
        guard let value else { continue }
        let kind = classifyText(value)
        if kind == .null { continue }
        counts[kind, default: 0] += 1
        nonNull += 1
    }
    if nonNull == 0 { return .string }

    // Whole numbers among decimals are decimals, dates among datetimes are datetimes
    func count(_ kind: TextClass) -> Int { counts[kind] ?? 0 }
    // Narrowest first, so ties go to the narrower type
    let candidates: [(DataType, Int)] = [
        (.integer, count(.integer)),
        (.float, count(.float) + count(.integer)),
        (.date, count(.date)),
        (.datetime, count(.datetime) + count(.date)),
        (.boolean, count(.boolean)),
    ]
    // The narrowest type that covers all values wins, else the one covering most values if it
    // reaches the share
    for (type, covered) in candidates where covered == nonNull { return type }
    var best = candidates[0]
    for candidate in candidates.dropFirst() where candidate.1 > best.1 { best = candidate }
    return Double(best.1) / Double(nonNull) >= mixedTypeShare ? best.0 : .string
}

// MARK: Names and geographic roles

private let geoNames: [String: GeoRole] = [
    "country": .country, "countryregion": .country, "nation": .country,
    "state": .state, "province": .state, "stateprovince": .state,
    "county": .county,
    "city": .city, "town": .city,
    "postcode": .postcode, "postalcode": .postcode, "zip": .postcode, "zipcode": .postcode,
    "latitude": .latitude, "lat": .latitude,
    "longitude": .longitude, "lon": .longitude, "lng": .longitude, "long": .longitude,
]

func isLetterOrNumber(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
        .decimalNumber, .letterNumber, .otherNumber:
        true
    default: false
    }
}

public func guessGeoRole(_ column: String, _ dataType: DataType) -> GeoRole? {
    let key = String(
        String.UnicodeScalarView(column.lowercased().unicodeScalars.filter(isLetterOrNumber)))
    guard let role = geoNames[key] else { return nil }

    let isNumber = dataType == .integer || dataType == .float
    if role == .latitude || role == .longitude { return isNumber ? role : nil }
    if role == .postcode { return isNumber || dataType == .string ? role : nil }
    return dataType == .string ? role : nil
}

/// `order_date` -> `Order Date`, `customer id` -> `Customer ID`. Names that already have
/// capitals are left alone apart from the underscores.
public func prettyName(_ column: String) -> String {
    var spaced = ""
    var inRun = false
    for scalar in column.unicodeScalars {
        if scalar == "_" {
            if !inRun { spaced.unicodeScalars.append(" ") }
            inRun = true
        } else {
            spaced.unicodeScalars.append(scalar)
            inRun = false
        }
    }
    var words: [String] = []
    var word = String.UnicodeScalarView()
    for scalar in spaced.unicodeScalars {
        if isJavaScriptSpace(scalar) {
            if !word.isEmpty { words.append(String(word)) }
            word = String.UnicodeScalarView()
        } else {
            word.append(scalar)
        }
    }
    if !word.isEmpty { words.append(String(word)) }
    if words.isEmpty { return column }
    let allLowerCase = column == column.lowercased()
    return
        words
        .map { word in
            if word.lowercased() == "id" { return "ID" }
            guard allLowerCase, let first = word.unicodeScalars.first else { return word }
            return String(first).uppercased()
                + String(String.UnicodeScalarView(word.unicodeScalars.dropFirst()))
        }
        .joined(separator: " ")
}

// MARK: Fields

public func defaultDimensionAggregation(_ dataType: DataType) -> Aggregation {
    dataType == .date || dataType == .datetime ? .max : .countd
}

/// One column -> one field, with id and name taken from the column
public func inferField(_ column: ColumnInfo, values: [String?]) -> ColumnField {
    let natural = naturalDataType(column.sqlType)
    let dataType = natural == .string ? inferTextType(values) : (natural ?? .string)
    let geoRole = guessGeoRole(column.name, dataType)
    let isNumber = dataType == .integer || dataType == .float

    var base = FieldBase(
        id: JSString(column.name), name: JSString(prettyName(column.name)), dataType: dataType,
        role: .dimension, kind: .discrete, defaultAggregation: defaultDimensionAggregation(dataType)
    )
    base.geoRole = geoRole

    // A numeric postcode is a code, not an amount
    if isNumber && geoRole != .postcode {
        base.role = .measure
        base.kind = .continuous
        base.defaultAggregation = geoRole != nil ? .avg : .sum
    }
    return ColumnField(base: base, column: JSString(column.name))
}

/// Make a name unique by adding ` (2)`, ` (3)`, ...
public func uniqueName(_ name: JSString, taken: Set<JSString>) -> JSString {
    var candidate = name
    var n = 2
    while taken.contains(candidate) {
        candidate = JSString(name.string + " (\(n))")
        n += 1
    }
    return candidate
}

/// Field ids starting with `$` are reserved for Measure Names / Measure Values
public func uniqueFieldId(_ column: JSString, taken: Set<Id>) -> Id {
    let base = column.hasPrefix("$") ? JSString("_" + column.string) : column
    var candidate = base
    var n = 2
    while taken.contains(candidate) {
        candidate = JSString(base.string + "_\(n)")
        n += 1
    }
    return candidate
}

/// All columns of a table -> fields. `sample` is a list of rows keyed by column name.
public func inferFields(_ columns: [ColumnInfo], sample: [[String: String?]]) -> [ColumnField] {
    var takenIds = Set<Id>()
    var takenNames = Set<JSString>()
    return columns.map { column in
        let values: [String?] = sample.map { $0[column.name] ?? nil }
        var field = inferField(column, values: values)
        field.base.id = uniqueFieldId(JSString(column.name), taken: takenIds)
        field.base.name = uniqueName(field.base.name, taken: takenNames)
        takenIds.insert(field.base.id)
        takenNames.insert(field.base.name)
        return field
    }
}
