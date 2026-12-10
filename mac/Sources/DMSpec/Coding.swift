import DMCore

/// Why a JSON value is not a workbook: the place in the document and what is wrong there.
public struct SpecDecodingError: Error, Hashable, Sendable, CustomStringConvertible {
    public var path: JSONPath
    public var message: String

    public init(path: JSONPath, message: String) {
        self.path = path
        self.message = message
    }

    public var description: String { "\(path): \(message)" }
}

/// A spec type that reads itself from a `JSONValue` and writes itself back to one.
///
/// The model never goes through `JSONDecoder`: that one can't tell a missing key from `null`,
/// can't hold a lone surrogate and reads numbers its own way. Reading is strict, like zod's
/// `strictObject`: a key the type doesn't know is an error that names its path, so a field the
/// Swift model forgot fails loudly instead of vanishing on the next save.
public protocol SpecCodable: Hashable, Sendable {
    init(json: JSONValue, path: JSONPath) throws
    var json: JSONValue { get }
}

extension SpecCodable {
    public init(json: JSONValue) throws {
        try self.init(json: json, path: .root)
    }
}

/// A union of string literals (`"sum"`, `"avg"`, ...) as a Swift enum.
public protocol StringEnum: SpecCodable, RawRepresentable, CaseIterable where RawValue == String {}

extension StringEnum {
    public init(json: JSONValue, path: JSONPath) throws {
        guard case .string(let text) = json else {
            throw SpecDecodingError(path: path, message: "Expected a string, received \(json.kind)")
        }
        // Compared by code unit: Swift's `==` would match a canonically equivalent spelling
        guard
            let match = Self.allCases.first(where: { $0.rawValue.utf16.elementsEqual(text.units) })
        else {
            let options = Self.allCases.map { "\"\($0.rawValue)\"" }.joined(separator: " | ")
            throw SpecDecodingError(
                path: path, message: "Invalid option: expected one of \(options)")
        }
        self = match
    }

    public var json: JSONValue { .string(JSString(rawValue)) }
}

extension JSString: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        self = try readString(json, path: path)
    }

    public var json: JSONValue { .string(self) }
}

extension Bool: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        guard case .bool(let value) = json else {
            throw SpecDecodingError(
                path: path, message: "Expected a boolean, received \(json.kind)")
        }
        self = value
    }

    public var json: JSONValue { .bool(self) }
}

// MARK: - Primitives

func readString(_ json: JSONValue, path: JSONPath, nonEmpty: Bool = false) throws -> JSString {
    guard case .string(let text) = json else {
        throw SpecDecodingError(path: path, message: "Expected a string, received \(json.kind)")
    }
    if nonEmpty && text.isEmpty {
        throw SpecDecodingError(
            path: path, message: "Too small: expected string to have at least 1 character")
    }
    return text
}

/// A non-empty string: what `idSchema` is
func readId(_ json: JSONValue, path: JSONPath) throws -> Id {
    try readString(json, path: path, nonEmpty: true)
}

/// What a number has to satisfy, as the zod chain says it (`.int().positive()`, `.gt(0).lt(1)`)
public struct NumberRule: Sendable {
    public var integer = false
    public var minimum: Double?
    public var exclusiveMinimum: Double?
    public var maximum: Double?
    public var exclusiveMaximum: Double?

    public static let any = NumberRule()
    public static let int = NumberRule(integer: true)
    public static let positive = NumberRule(exclusiveMinimum: 0)
    public static let nonNegative = NumberRule(minimum: 0)
    public static let positiveInteger = NumberRule(integer: true, exclusiveMinimum: 0)
    public static let nonNegativeInteger = NumberRule(integer: true, minimum: 0)

    public static func int(minimum: Double, maximum: Double? = nil) -> NumberRule {
        NumberRule(integer: true, minimum: minimum, maximum: maximum)
    }
}

func readDouble(_ json: JSONValue, path: JSONPath, rule: NumberRule = .any) throws -> Double {
    guard case .number(let value) = json else {
        throw SpecDecodingError(path: path, message: "Expected a number, received \(json.kind)")
    }
    // zod refuses NaN and infinity, which is what a JSON number like 1e999 reads as
    guard value.isFinite else {
        throw SpecDecodingError(path: path, message: "Invalid input: expected a finite number")
    }
    if rule.integer && (value != value.rounded() || abs(value) > 9_007_199_254_740_991) {
        throw SpecDecodingError(path: path, message: "Invalid input: expected int, received number")
    }
    if let minimum = rule.minimum, value < minimum {
        throw SpecDecodingError(
            path: path, message: "Too small: expected number to be >=\(jsString(minimum))")
    }
    if let minimum = rule.exclusiveMinimum, value <= minimum {
        throw SpecDecodingError(
            path: path, message: "Too small: expected number to be >\(jsString(minimum))")
    }
    if let maximum = rule.maximum, value > maximum {
        throw SpecDecodingError(
            path: path, message: "Too big: expected number to be <=\(jsString(maximum))")
    }
    if let maximum = rule.exclusiveMaximum, value >= maximum {
        throw SpecDecodingError(
            path: path, message: "Too big: expected number to be <\(jsString(maximum))")
    }
    return value
}

func readInt(_ json: JSONValue, path: JSONPath, rule: NumberRule = .int) throws -> Int {
    var rule = rule
    rule.integer = true
    return Int(try readDouble(json, path: path, rule: rule))
}

func readArray(_ json: JSONValue, path: JSONPath, minimum: Int = 0) throws -> [JSONValue] {
    guard case .array(let items) = json else {
        throw SpecDecodingError(path: path, message: "Expected an array, received \(json.kind)")
    }
    if items.count < minimum {
        throw SpecDecodingError(
            path: path,
            message: "Too small: expected array to have >=\(minimum) item\(minimum == 1 ? "" : "s")"
        )
    }
    return items
}

func decodeArray<T: SpecCodable>(
    _ json: JSONValue, path: JSONPath, minimum: Int = 0, as type: T.Type = T.self
) throws -> [T] {
    try readArray(json, path: path, minimum: minimum).enumerated().map { index, item in
        try T(json: item, path: path.appending(index))
    }
}

// MARK: - Objects

/// Reads the keys of one JSON object and, at the end, refuses the ones nobody asked for.
///
/// `required` fails when the key is missing. `optional` gives `nil` for a missing key and still
/// fails for a `null`, which zod's `.optional()` refuses too. A key that holds `null` on
/// purpose is a `Scalar.null` or a type with a case for it, never a missing key.
public struct ObjectDecoder {
    public let path: JSONPath
    private let record: OrderedRecord<JSONValue>
    private var used: Set<JSString> = []

    public init(_ json: JSONValue, path: JSONPath) throws {
        guard case .object(let record) = json else {
            throw SpecDecodingError(
                path: path, message: "Expected an object, received \(json.kind)")
        }
        self.path = path
        self.record = record
    }

    /// The error for a key that has the wrong value
    public func failure(_ key: String, _ message: String) -> SpecDecodingError {
        SpecDecodingError(path: path.appending(key), message: message)
    }

    private mutating func take(_ key: String) -> JSONValue? {
        used.insert(JSString(key))
        return record[key]
    }

    private mutating func takeRequired(_ key: String) throws -> JSONValue {
        guard let value = take(key) else {
            throw failure(key, "Invalid input: expected the key, but it is missing")
        }
        return value
    }

    /// The value of a key, for a union that has to look at it first (nil: missing)
    public mutating func raw(_ key: String) -> JSONValue? {
        take(key)
    }

    /// The value of a discriminator key, as a string, checked against the spellings a union has.
    public mutating func discriminator(_ key: String, among options: [String]) throws -> String {
        let value = try takeRequired(key)
        guard case .string(let text) = value,
            let match = options.first(where: { $0.utf16.elementsEqual(text.units) })
        else {
            let shown = options.map { "\"\($0)\"" }.joined(separator: " | ")
            throw failure(key, "Invalid input: expected one of \(shown)")
        }
        return match
    }

    /// Fails with the first key that nobody read
    public func finish() throws {
        for key in record.keys where !used.contains(key) {
            throw SpecDecodingError(path: path.appending(key), message: "Unrecognized key")
        }
    }

    // MARK: Generic

    public mutating func decode<T: SpecCodable>(_ key: String, as type: T.Type = T.self) throws -> T
    {
        try T(json: try takeRequired(key), path: path.appending(key))
    }

    public mutating func decodeIfPresent<T: SpecCodable>(_ key: String, as type: T.Type = T.self)
        throws
        -> T?
    {
        guard let value = take(key) else { return nil }
        return try T(json: value, path: path.appending(key))
    }

    public mutating func decodeArray<T: SpecCodable>(
        _ key: String, minimum: Int = 0, as type: T.Type = T.self
    ) throws -> [T] {
        try DMSpec.decodeArray(try takeRequired(key), path: path.appending(key), minimum: minimum)
    }

    public mutating func decodeArrayIfPresent<T: SpecCodable>(
        _ key: String, minimum: Int = 0, as type: T.Type = T.self
    ) throws -> [T]? {
        guard let value = take(key) else { return nil }
        return try DMSpec.decodeArray(value, path: path.appending(key), minimum: minimum)
    }

    /// A record: an object whose keys are data (member names, ids). `nonEmptyKeys` is
    /// `z.record(idSchema, ...)`.
    public mutating func decodeRecord<T: SpecCodable>(
        _ key: String, nonEmptyKeys: Bool = false, as type: T.Type = T.self
    ) throws -> OrderedRecord<T> {
        try DMSpec.decodeRecord(
            try takeRequired(key), path: path.appending(key), nonEmptyKeys: nonEmptyKeys)
    }

    public mutating func decodeRecordIfPresent<T: SpecCodable>(
        _ key: String, nonEmptyKeys: Bool = false, as type: T.Type = T.self
    ) throws -> OrderedRecord<T>? {
        guard let value = take(key) else { return nil }
        return try DMSpec.decodeRecord(value, path: path.appending(key), nonEmptyKeys: nonEmptyKeys)
    }

    // MARK: Primitives

    public mutating func id(_ key: String) throws -> Id {
        try readId(try takeRequired(key), path: path.appending(key))
    }

    public mutating func idIfPresent(_ key: String) throws -> Id? {
        guard let value = take(key) else { return nil }
        return try readId(value, path: path.appending(key))
    }

    public mutating func ids(_ key: String, minimum: Int = 0) throws -> [Id] {
        let at = path.appending(key)
        return try readArray(try takeRequired(key), path: at, minimum: minimum).enumerated().map {
            try readId($1, path: at.appending($0))
        }
    }

    public mutating func string(_ key: String, nonEmpty: Bool = false) throws -> JSString {
        try readString(try takeRequired(key), path: path.appending(key), nonEmpty: nonEmpty)
    }

    public mutating func stringIfPresent(_ key: String, nonEmpty: Bool = false) throws -> JSString?
    {
        guard let value = take(key) else { return nil }
        return try readString(value, path: path.appending(key), nonEmpty: nonEmpty)
    }

    public mutating func strings(_ key: String, minimum: Int = 0, nonEmptyItems: Bool = false)
        throws
        -> [JSString]
    {
        let at = path.appending(key)
        return try readArray(try takeRequired(key), path: at, minimum: minimum).enumerated().map {
            try readString($1, path: at.appending($0), nonEmpty: nonEmptyItems)
        }
    }

    public mutating func bool(_ key: String) throws -> Bool {
        try decode(key)
    }

    public mutating func boolIfPresent(_ key: String) throws -> Bool? {
        try decodeIfPresent(key)
    }

    public mutating func double(_ key: String, rule: NumberRule = .any) throws -> Double {
        try readDouble(try takeRequired(key), path: path.appending(key), rule: rule)
    }

    public mutating func doubleIfPresent(_ key: String, rule: NumberRule = .any) throws -> Double? {
        guard let value = take(key) else { return nil }
        return try readDouble(value, path: path.appending(key), rule: rule)
    }

    public mutating func int(_ key: String, rule: NumberRule = .int) throws -> Int {
        try readInt(try takeRequired(key), path: path.appending(key), rule: rule)
    }

    public mutating func intIfPresent(_ key: String, rule: NumberRule = .int) throws -> Int? {
        guard let value = take(key) else { return nil }
        return try readInt(value, path: path.appending(key), rule: rule)
    }
}

func decodeRecord<T: SpecCodable>(_ json: JSONValue, path: JSONPath, nonEmptyKeys: Bool) throws
    -> OrderedRecord<T>
{
    guard case .object(let record) = json else {
        throw SpecDecodingError(path: path, message: "Expected an object, received \(json.kind)")
    }
    var result = OrderedRecord<T>()
    for entry in record {
        if nonEmptyKeys && entry.key.isEmpty {
            throw SpecDecodingError(
                path: path,
                message: "Invalid key in record: expected a string with at least 1 character")
        }
        result[entry.key] = try T(json: entry.value, path: path.appending(entry.key))
    }
    return result
}

// MARK: - Writing

/// An object from the keys that are there: a `nil` value is a key that stays out of the file.
func object(_ pairs: KeyValuePairs<String, JSONValue?>) -> JSONValue {
    var record = OrderedRecord<JSONValue>()
    for (key, value) in pairs {
        if let value { record[key] = value }
    }
    return .object(record)
}

/// The same for a union branch: `kind` and the payload's keys. `fields` are the payload's own.
func tagged(_ key: String, _ tag: String, _ payload: JSONValue) -> JSONValue {
    guard case .object(var record) = payload else { return payload }
    record[key] = .string(JSString(tag))
    return .object(record)
}

extension Sequence where Element: SpecCodable {
    var jsonArray: JSONValue { .array(map(\.json)) }
}

extension OrderedRecord where Value: SpecCodable {
    var jsonRecord: JSONValue {
        var record = OrderedRecord<JSONValue>()
        for entry in self { record[entry.key] = entry.value.json }
        return .object(record)
    }
}

extension Optional where Wrapped: SpecCodable {
    var optionalJSON: JSONValue? { map(\.json) }
}

func jsonNumber(_ value: Int) -> JSONValue { .number(Double(value)) }
func jsonString(_ text: String) -> JSONValue { .string(JSString(text)) }
