import DMCore

// The workbook (port of src/spec/workbook.ts): the root of a .dmw file and the only persistent
// state of the app. It holds everything a user did that should survive save, undo and share,
// and nothing else: no query results, selection, hover, scroll position or undo history.

/// Bump on every change that makes an older file invalid, and add a migration for it
public let currentVersion = 1

public struct ParameterListValue: Hashable, Sendable {
    public var value: Scalar
    public var alias: JSString?

    public init(value: Scalar, alias: JSString? = nil) {
        self.value = value
        self.alias = alias
    }
}

extension ParameterListValue: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        value = try object.decode("value")
        alias = try object.stringIfPresent("alias")
        try object.finish()
    }

    public var json: JSONValue {
        object(["value": value.json, "alias": alias.map { .string($0) }])
    }
}

/// A bound of a parameter's range: a number, or a date as ISO text
public enum NumberOrText: Hashable, Sendable {
    case number(Double)
    case text(JSString)
}

extension NumberOrText: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        switch json {
        case .number: self = .number(try readDouble(json, path: path))
        case .string(let text): self = .text(text)
        default: throw SpecDecodingError(path: path, message: "Invalid input")
        }
    }

    public var json: JSONValue {
        switch self {
        case .number(let value): .number(value)
        case .text(let text): .string(text)
        }
    }
}

public enum ParameterAllowed: Hashable, Sendable {
    case all
    case list(values: [ParameterListValue])
    /// Numbers and dates. Dates are ISO strings.
    case range(min: NumberOrText?, max: NumberOrText?, step: Double?)
}

extension ParameterAllowed: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("kind", among: ["all", "list", "range"]) {
        case "all": self = .all
        case "list": self = .list(values: try object.decodeArray("values", minimum: 1))
        default:
            self = .range(
                min: try object.decodeIfPresent("min"), max: try object.decodeIfPresent("max"),
                step: try object.doubleIfPresent("step", rule: .positive))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .all: object(["kind": jsonString("all")])
        case .list(let values): object(["kind": jsonString("list"), "values": values.jsonArray])
        case .range(let min, let max, let step):
            object([
                "kind": jsonString("range"), "min": min.optionalJSON, "max": max.optionalJSON,
                "step": step.map { .number($0) },
            ])
        }
    }
}

/// "Value when workbook opens": take it from a field's aggregate instead of `value`
public struct ParameterOnOpen: Hashable, Sendable {
    public var dataSourceId: Id
    public var field: Id
    public var aggregation: Aggregation

    public init(dataSourceId: Id, field: Id, aggregation: Aggregation) {
        self.dataSourceId = dataSourceId
        self.field = field
        self.aggregation = aggregation
    }
}

extension ParameterOnOpen: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        dataSourceId = try object.id("dataSourceId")
        field = try object.id("field")
        aggregation = try object.decode("aggregation")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "dataSourceId": .string(dataSourceId), "field": .string(field),
            "aggregation": aggregation.json,
        ])
    }
}

/// A workbook-wide, single-valued variable the user controls. Not tied to a data source.
public struct Parameter: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var dataType: DataType
    /// Current value
    public var value: Scalar
    public var allowed: ParameterAllowed
    public var onOpen: ParameterOnOpen?
    public var format: JSString?

    public init(
        id: Id, name: JSString, dataType: DataType, value: Scalar, allowed: ParameterAllowed,
        onOpen: ParameterOnOpen? = nil, format: JSString? = nil
    ) {
        self.id = id
        self.name = name
        self.dataType = dataType
        self.value = value
        self.allowed = allowed
        self.onOpen = onOpen
        self.format = format
    }
}

extension Parameter: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        dataType = try object.decode("dataType")
        value = try object.decode("value")
        allowed = try object.decode("allowed")
        onOpen = try object.decodeIfPresent("onOpen")
        format = try object.stringIfPresent("format")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "dataType": dataType.json,
            "value": value.json, "allowed": allowed.json, "onOpen": onOpen.optionalJSON,
            "format": format.map { .string($0) },
        ])
    }
}

public struct Workbook: Hashable, Sendable {
    public var dataSources: [DataSource]
    public var parameters: [Parameter]
    public var sheets: [Sheet]
    public var dashboards: [Dashboard]
    /// Left out when there are none, so files without stories look as they did before stories
    /// existed. `nil` (no key) and `[]` (an empty list) are kept apart.
    public var stories: [Story]?
    /// Tab order of sheets, dashboards and stories
    public var order: [Id]

    public init(
        dataSources: [DataSource] = [], parameters: [Parameter] = [], sheets: [Sheet] = [],
        dashboards: [Dashboard] = [], stories: [Story]? = nil, order: [Id] = []
    ) {
        self.dataSources = dataSources
        self.parameters = parameters
        self.sheets = sheets
        self.dashboards = dashboards
        self.stories = stories
        self.order = order
    }
}

extension Workbook: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let version = try object.int("version")
        guard version == currentVersion else {
            throw object.failure("version", "Invalid input: expected \(currentVersion)")
        }
        dataSources = try object.decodeArray("dataSources")
        parameters = try object.decodeArray("parameters")
        sheets = try object.decodeArray("sheets")
        dashboards = try object.decodeArray("dashboards")
        stories = try object.decodeArrayIfPresent("stories")
        order = try object.ids("order")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "version": jsonNumber(currentVersion), "dataSources": dataSources.jsonArray,
            "parameters": parameters.jsonArray, "sheets": sheets.jsonArray,
            "dashboards": dashboards.jsonArray, "stories": stories?.jsonArray,
            "order": .array(order.map { .string($0) }),
        ])
    }
}
