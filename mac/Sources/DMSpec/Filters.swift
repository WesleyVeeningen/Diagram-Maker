import DMCore

// Filters (port of src/spec/filters.ts). The stage decides where a filter runs in the order of
// operations; "Add to context" only changes the stage.

/// Pick from a list. Null is a normal member, so "include null" is `.null` in `values`.
public struct ListCondition: Hashable, Sendable {
    public var values: [Scalar]
    public var exclude: Bool

    public init(values: [Scalar], exclude: Bool) {
        self.values = values
        self.exclude = exclude
    }
}

/// A bound of a range: a number, a date as ISO text, or a parameter
public enum RangeBound: Hashable, Sendable {
    case number(Double)
    case text(JSString)
    case parameter(ParameterRef)
}

extension RangeBound: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        switch json {
        case .number: self = .number(try readDouble(json, path: path))
        case .string(let text): self = .text(text)
        case .object: self = .parameter(try ParameterRef(json: json, path: path))
        default: throw SpecDecodingError(path: path, message: "Invalid input")
        }
    }

    public var json: JSONValue {
        switch self {
        case .number(let value): .number(value)
        case .text(let text): .string(text)
        case .parameter(let reference): reference.json
        }
    }
}

/// Range of values / At least / At most, inclusive on both ends
public struct RangeCondition: Hashable, Sendable {
    public var min: RangeBound?
    public var max: RangeBound?
    public var includeNull: Bool

    public init(min: RangeBound? = nil, max: RangeBound? = nil, includeNull: Bool) {
        self.min = min
        self.max = max
        self.includeNull = includeNull
    }
}

public enum SpecialKeep: String, StringEnum {
    case null, nonNull
}

/// "Special": keep only null values or only non-null values
public struct SpecialCondition: Hashable, Sendable {
    public var keep: SpecialKeep

    public init(keep: SpecialKeep) {
        self.keep = keep
    }
}

public enum WildcardMode: String, StringEnum {
    case contains, startsWith, endsWith, exact
}

/// Case-insensitive text match. An empty pattern matches everything.
public struct WildcardCondition: Hashable, Sendable {
    public var mode: WildcardMode
    public var pattern: JSString
    public var exclude: Bool

    public init(mode: WildcardMode, pattern: JSString, exclude: Bool) {
        self.mode = mode
        self.pattern = pattern
        self.exclude = exclude
    }
}

public enum RelativeDateMode: String, StringEnum {
    case previous, this, next, lastN, nextN, toDate
}

/// The anchor of a relative date filter: a date as ISO text or a parameter
public enum RelativeAnchor: Hashable, Sendable {
    case text(JSString)
    case parameter(ParameterRef)
}

extension RelativeAnchor: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        switch json {
        case .string(let text): self = .text(text)
        case .object: self = .parameter(try ParameterRef(json: json, path: path))
        default: throw SpecDecodingError(path: path, message: "Invalid input")
        }
    }

    public var json: JSONValue {
        switch self {
        case .text(let text): .string(text)
        case .parameter(let reference): reference.json
        }
    }
}

/// Previous / this / next unit, last N, next N, or unit to date. The anchor defaults to today
/// (the compiler gets "now" passed in).
public struct RelativeDateCondition: Hashable, Sendable {
    public var unit: DateTrunc
    public var mode: RelativeDateMode
    public var n: Int?
    public var anchor: RelativeAnchor?
    public var includeNull: Bool

    public init(
        unit: DateTrunc, mode: RelativeDateMode, n: Int? = nil, anchor: RelativeAnchor? = nil,
        includeNull: Bool
    ) {
        self.unit = unit
        self.mode = mode
        self.n = n
        self.anchor = anchor
        self.includeNull = includeNull
    }
}

/// Selected marks from a filter action: keep (or drop) these exact combinations of values.
/// `fields[0]` is the filter's own field.
public struct TuplesCondition: Hashable, Sendable {
    public var fields: [DimRef]
    public var values: [[Scalar]]
    public var exclude: Bool

    public init(fields: [DimRef], values: [[Scalar]], exclude: Bool) {
        self.fields = fields
        self.values = values
        self.exclude = exclude
    }
}

/// Conditions that work on single rows, so they can run before aggregation
public enum RowFilterCondition: Hashable, Sendable {
    case list(ListCondition)
    case range(RangeCondition)
    case special(SpecialCondition)
    case wildcard(WildcardCondition)
    case relativeDate(RelativeDateCondition)
    case formula(FormulaCondition)

    static let kinds = ["list", "range", "special", "wildcard", "relativeDate", "formula"]
}

public enum FilterCondition: Hashable, Sendable {
    case list(ListCondition)
    case range(RangeCondition)
    case special(SpecialCondition)
    case wildcard(WildcardCondition)
    case relativeDate(RelativeDateCondition)
    case formula(FormulaCondition)
    case compare(CompareCondition)
    case topN(TopN)
    case tuples(TuplesCondition)

    public init(_ row: RowFilterCondition) {
        switch row {
        case .list(let value): self = .list(value)
        case .range(let value): self = .range(value)
        case .special(let value): self = .special(value)
        case .wildcard(let value): self = .wildcard(value)
        case .relativeDate(let value): self = .relativeDate(value)
        case .formula(let value): self = .formula(value)
        }
    }

    /// The same condition when it works on single rows
    public var rowCondition: RowFilterCondition? {
        switch self {
        case .list(let value): .list(value)
        case .range(let value): .range(value)
        case .special(let value): .special(value)
        case .wildcard(let value): .wildcard(value)
        case .relativeDate(let value): .relativeDate(value)
        case .formula(let value): .formula(value)
        case .compare, .topN, .tuples: nil
        }
    }
}

/// Reads the keys of a row-level condition once its `kind` is known. The caller finishes the object.
private func readRowCondition(_ kind: String, _ object: inout ObjectDecoder) throws
    -> RowFilterCondition
{
    switch kind {
    case "list":
        return .list(
            ListCondition(
                values: try object.decodeArray("values"), exclude: try object.bool("exclude")))
    case "range":
        return .range(
            RangeCondition(
                min: try object.decodeIfPresent("min"), max: try object.decodeIfPresent("max"),
                includeNull: try object.bool("includeNull")))
    case "special":
        return .special(SpecialCondition(keep: try object.decode("keep")))
    case "wildcard":
        return .wildcard(
            WildcardCondition(
                mode: try object.decode("mode"), pattern: try object.string("pattern"),
                exclude: try object.bool("exclude")))
    case "relativeDate":
        return .relativeDate(
            RelativeDateCondition(
                unit: try object.decode("unit"), mode: try object.decode("mode"),
                n: try object.intIfPresent("n", rule: .positiveInteger),
                anchor: try object.decodeIfPresent("anchor"),
                includeNull: try object.bool("includeNull")))
    default:
        return .formula(FormulaCondition(formula: try object.string("formula")))
    }
}

private func rowConditionJSON(_ condition: RowFilterCondition) -> JSONValue {
    switch condition {
    case .list(let value):
        object([
            "kind": jsonString("list"), "values": value.values.jsonArray,
            "exclude": .bool(value.exclude),
        ])
    case .range(let value):
        object([
            "kind": jsonString("range"), "min": value.min.optionalJSON,
            "max": value.max.optionalJSON,
            "includeNull": .bool(value.includeNull),
        ])
    case .special(let value):
        object(["kind": jsonString("special"), "keep": value.keep.json])
    case .wildcard(let value):
        object([
            "kind": jsonString("wildcard"), "mode": value.mode.json,
            "pattern": .string(value.pattern), "exclude": .bool(value.exclude),
        ])
    case .relativeDate(let value):
        object([
            "kind": jsonString("relativeDate"), "unit": value.unit.json, "mode": value.mode.json,
            "n": value.n.map(jsonNumber), "anchor": value.anchor.optionalJSON,
            "includeNull": .bool(value.includeNull),
        ])
    case .formula(let value):
        value.json
    }
}

extension RowFilterCondition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        self = try readRowCondition(try object.discriminator("kind", among: Self.kinds), &object)
        try object.finish()
    }

    public var json: JSONValue { rowConditionJSON(self) }
}

extension FilterCondition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let kind = try object.discriminator(
            "kind", among: RowFilterCondition.kinds + ["compare", "topN", "tuples"])
        switch kind {
        case "compare":
            // CompareCondition reads its own `kind`
            self = .compare(try CompareCondition(json: json, path: path))
            return
        case "topN":
            self = .topN(try TopN(object: &object))
        case "tuples":
            self = .tuples(
                TuplesCondition(
                    fields: try object.decodeArray("fields", minimum: 1),
                    values: try Self.readTuples(&object),
                    exclude: try object.bool("exclude")))
        default:
            self = Self(try readRowCondition(kind, &object))
        }
        try object.finish()
    }

    private static func readTuples(_ object: inout ObjectDecoder) throws -> [[Scalar]] {
        guard let raw = object.raw("values") else {
            throw object.failure("values", "Invalid input: expected the key, but it is missing")
        }
        let path = object.path.appending("values")
        return try readArray(raw, path: path).enumerated().map { index, row in
            try DMSpec.decodeArray(row, path: path.appending(index))
        }
    }

    public var json: JSONValue {
        if let row = rowCondition { return rowConditionJSON(row) }
        switch self {
        case .compare(let value):
            return value.json
        case .topN(let value):
            return tagged("kind", "topN", value.fields)
        case .tuples(let value):
            return object([
                "kind": jsonString("tuples"), "fields": value.fields.jsonArray,
                "values": .array(value.values.map { $0.jsonArray }),
                "exclude": .bool(value.exclude),
            ])
        default:
            fatalError("every row-level condition has a rowCondition")
        }
    }
}

/// Where a sheet filter runs:
/// - `context` (step 3): a dimension filter promoted to context
/// - `dimension` (step 5): row level. Also used for a measure filtered on "All values".
/// - `measure` (step 7): an aggregated measure (HAVING). Needs `aggregation`.
/// - `tableCalc` (step 9): hides marks after table calcs. Never recomputes them.
public enum FilterStage: String, StringEnum {
    case context, dimension, measure, tableCalc
}

/// Written by a dashboard filter action, not by the user
public struct FilterOrigin: Hashable, Sendable {
    public var actionId: Id

    public init(actionId: Id) {
        self.actionId = actionId
    }
}

extension FilterOrigin: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        actionId = try object.id("actionId")
        try object.finish()
    }

    public var json: JSONValue { object(["actionId": .string(actionId)]) }
}

public struct Filter: Hashable, Sendable {
    public var id: Id
    public var field: Id
    public var date: DateOption?
    public var stage: FilterStage
    public var aggregation: Aggregation?
    /// A quick table calc that is filtered (stage `tableCalc`), like a filter on a running total
    public var tableCalc: TableCalc?
    public var condition: FilterCondition
    public var origin: FilterOrigin?

    public init(
        id: Id, field: Id, date: DateOption? = nil, stage: FilterStage,
        aggregation: Aggregation? = nil, tableCalc: TableCalc? = nil, condition: FilterCondition,
        origin: FilterOrigin? = nil
    ) {
        self.id = id
        self.field = field
        self.date = date
        self.stage = stage
        self.aggregation = aggregation
        self.tableCalc = tableCalc
        self.condition = condition
        self.origin = origin
    }
}

extension Filter: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        field = try object.id("field")
        date = try object.decodeIfPresent("date")
        stage = try object.decode("stage")
        aggregation = try object.decodeIfPresent("aggregation")
        tableCalc = try object.decodeIfPresent("tableCalc")
        condition = try object.decode("condition")
        origin = try object.decodeIfPresent("origin")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "field": .string(field), "date": date.optionalJSON,
            "stage": stage.json, "aggregation": aggregation.optionalJSON,
            "tableCalc": tableCalc.optionalJSON, "condition": condition.json,
            "origin": origin.optionalJSON,
        ])
    }
}

/// Extract (step 1) and data source (step 2) filters. Row level only, and the same for every
/// sheet on the data source.
public struct SourceFilter: Hashable, Sendable {
    public var id: Id
    public var field: Id
    public var date: DateOption?
    public var condition: RowFilterCondition

    public init(id: Id, field: Id, date: DateOption? = nil, condition: RowFilterCondition) {
        self.id = id
        self.field = field
        self.date = date
        self.condition = condition
    }
}

extension SourceFilter: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        field = try object.id("field")
        date = try object.decodeIfPresent("date")
        condition = try object.decode("condition")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "field": .string(field), "date": date.optionalJSON,
            "condition": condition.json,
        ])
    }
}
