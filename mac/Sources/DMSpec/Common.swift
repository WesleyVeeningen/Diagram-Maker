import DMCore

// Building blocks shared by every part of the spec (port of src/spec/common.ts): ids, values,
// data types, aggregations and date options.

/// Ids are stable strings, never display names. Compared by code unit, so two spellings of the
/// same-looking id are two ids, as they are on the web.
public typealias Id = JSString
public typealias FieldId = Id

/// One cell value. Dates and datetimes are ISO strings (`"2024-02-29"`).
/// `null` is a normal member, so "include null" is `.null` in a list of values.
public enum Scalar: Hashable, Sendable {
    case string(JSString)
    case number(Double)
    case bool(Bool)
    case null
}

extension Scalar: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        switch json {
        case .string(let text): self = .string(text)
        case .bool(let flag): self = .bool(flag)
        case .null: self = .null
        case .number:
            self = .number(try readDouble(json, path: path))
        case .array, .object:
            throw SpecDecodingError(path: path, message: "Invalid input")
        }
    }

    public var json: JSONValue {
        switch self {
        case .string(let text): .string(text)
        case .number(let value): .number(value)
        case .bool(let flag): .bool(flag)
        case .null: .null
        }
    }
}

extension Scalar: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByFloatLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral
{
    public init(stringLiteral value: String) { self = .string(JSString(value)) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(nilLiteral: ()) { self = .null }
}

/// A value that comes from a parameter instead of being typed in (Top N, bin size, anchors, ...)
public struct ParameterRef: Hashable, Sendable {
    public var parameter: Id

    public init(parameter: Id) {
        self.parameter = parameter
    }
}

extension ParameterRef: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        parameter = try object.id("parameter")
        try object.finish()
    }

    public var json: JSONValue { object(["parameter": .string(parameter)]) }
}

/// A number or a parameter that supplies it. The literal half follows `rule`, so a Top N that
/// is "a positive integer or a parameter" is `ParameterOr<Int>`.
public enum ParameterOr<Value: Hashable & Sendable>: Hashable, Sendable {
    case value(Value)
    case parameter(ParameterRef)
}

extension ParameterOr where Value == Int {
    static func read(_ json: JSONValue, path: JSONPath, rule: NumberRule) throws -> Self {
        if case .object = json { return .parameter(try ParameterRef(json: json, path: path)) }
        return .value(try readInt(json, path: path, rule: rule))
    }

    var json: JSONValue {
        switch self {
        case .value(let value): jsonNumber(value)
        case .parameter(let reference): reference.json
        }
    }
}

extension ParameterOr where Value == Double {
    static func read(_ json: JSONValue, path: JSONPath, rule: NumberRule) throws -> Self {
        if case .object = json { return .parameter(try ParameterRef(json: json, path: path)) }
        return .value(try readDouble(json, path: path, rule: rule))
    }

    var json: JSONValue {
        switch self {
        case .value(let value): .number(value)
        case .parameter(let reference): reference.json
        }
    }
}

public enum DataType: String, StringEnum {
    case string, integer, float, boolean, date, datetime
}

public enum Role: String, StringEnum {
    case dimension, measure
}

/// Discrete draws headers (blue), continuous draws an axis (green)
public enum Kind: String, StringEnum {
    case discrete, continuous
}

/// `agg` means "the calculation already aggregates", like `SUM([Profit]) / SUM([Sales])`.
public enum Aggregation: String, StringEnum {
    case sum, avg, median, count, countd, min, max, attr, stdev, stdevp, `var`, varp, agg
}

/// Discrete labels where January 2023 and January 2024 fall together
public enum DatePart: String, StringEnum {
    case year, quarter, month, week, weekday, day, hour, minute, second
}

/// Actual moments in time (each month of each year)
public enum DateTrunc: String, StringEnum {
    case year, quarter, month, week, day, hour, minute, second
}

public enum SortDirection: String, StringEnum {
    case asc, desc
}

public enum WeekStart: String, StringEnum {
    case sunday, monday
}

/// How a date field is used by a pill, filter or table calc: `part` is DATEPART (discrete by
/// default), `trunc` is DATETRUNC (continuous by default), `exact` is the raw value.
public enum DateOption: Hashable, Sendable {
    case part(DatePart)
    case trunc(DateTrunc)
    case exact
}

extension DateOption: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["part", "trunc", "exact"]) {
        case "part": self = .part(try object.decode("part"))
        case "trunc": self = .trunc(try object.decode("level"))
        default: self = .exact
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .part(let part): object(["mode": jsonString("part"), "part": part.json])
        case .trunc(let level): object(["mode": jsonString("trunc"), "level": level.json])
        case .exact: object(["mode": jsonString("exact")])
        }
    }
}

/// A dimension "by value": a field plus how its dates are cut. Used where a reference must
/// survive pills being moved or re-added, like table calc addressing and action filters.
public struct DimRef: Hashable, Sendable {
    public var field: Id
    public var date: DateOption?

    public init(field: Id, date: DateOption? = nil) {
        self.field = field
        self.date = date
    }
}

extension DimRef: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        field = try object.id("field")
        date = try object.decodeIfPresent("date")
        try object.finish()
    }

    public var json: JSONValue { object(["field": .string(field), "date": date.optionalJSON]) }
}

public enum Comparison: String, StringEnum {
    case equal = "="
    case notEqual = "<>"
    case less = "<"
    case lessOrEqual = "<="
    case greater = ">"
    case greaterOrEqual = ">="
}

/// `SUM(Sales) > 1000`: compare an aggregate per member against a value
public struct CompareCondition: Hashable, Sendable {
    public var by: Id
    public var aggregation: Aggregation
    public var op: Comparison
    public var value: ParameterOr<Double>

    public init(by: Id, aggregation: Aggregation, op: Comparison, value: ParameterOr<Double>) {
        self.by = by
        self.aggregation = aggregation
        self.op = op
        self.value = value
    }
}

extension CompareCondition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        _ = try object.discriminator("kind", among: ["compare"])
        by = try object.id("by")
        aggregation = try object.decode("aggregation")
        op = try object.decode("op")
        let valuePath = path.appending("value")
        guard let raw = object.raw("value") else {
            throw object.failure("value", "Invalid input: expected the key, but it is missing")
        }
        value = try .read(raw, path: valuePath, rule: .any)
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "kind": jsonString("compare"), "by": .string(by), "aggregation": aggregation.json,
            "op": op.json, "value": value.json,
        ])
    }
}

/// A boolean calc formula, written in the calc language (parsed by DMCalc, never pasted into SQL)
public struct FormulaCondition: Hashable, Sendable {
    public var formula: JSString

    public init(formula: JSString) {
        self.formula = formula
    }
}

extension FormulaCondition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        _ = try object.discriminator("kind", among: ["formula"])
        formula = try object.string("formula")
        try object.finish()
    }

    public var json: JSONValue {
        object(["kind": jsonString("formula"), "formula": .string(formula)])
    }
}

public enum TopDirection: String, StringEnum {
    case top, bottom
}

/// "Top 10 by SUM(Sales)". N can be a parameter.
public struct TopN: Hashable, Sendable {
    public var direction: TopDirection
    public var n: ParameterOr<Int>
    public var by: Id
    public var aggregation: Aggregation

    public init(direction: TopDirection, n: ParameterOr<Int>, by: Id, aggregation: Aggregation) {
        self.direction = direction
        self.n = n
        self.by = by
        self.aggregation = aggregation
    }

    /// Reads the keys of a topN from an object that may also carry a `kind`
    init(object: inout ObjectDecoder) throws {
        direction = try object.decode("direction")
        guard let raw = object.raw("n") else {
            throw object.failure("n", "Invalid input: expected the key, but it is missing")
        }
        n = try .read(raw, path: object.path.appending("n"), rule: .positiveInteger)
        by = try object.id("by")
        aggregation = try object.decode("aggregation")
    }

    /// The keys without a `kind`, for a union branch to tag
    var fields: JSONValue {
        object([
            "direction": direction.json, "n": n.json, "by": .string(by),
            "aggregation": aggregation.json,
        ])
    }
}
