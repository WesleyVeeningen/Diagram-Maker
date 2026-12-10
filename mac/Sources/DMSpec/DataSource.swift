import DMCore

// Data sources and their fields (port of src/spec/dataSource.ts).

public enum GeoRole: String, StringEnum {
    case country, state, county, city, postcode, latitude, longitude
}

/// The properties every kind of field has. Strings and booleans can only be discrete (checked
/// by validate(), not by decoding).
public struct FieldBase: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var dataType: DataType
    public var role: Role
    public var kind: Kind
    public var defaultAggregation: Aggregation
    public var geoRole: GeoRole?
    public var hidden: Bool?
    /// Display names for values, keyed by the value as text
    public var aliases: OrderedRecord<JSString>?
    /// d3-format specifier for numbers, like `$,.2f`
    public var format: JSString?
    public var description: JSString?

    public init(
        id: Id, name: JSString, dataType: DataType, role: Role, kind: Kind,
        defaultAggregation: Aggregation, geoRole: GeoRole? = nil, hidden: Bool? = nil,
        aliases: OrderedRecord<JSString>? = nil, format: JSString? = nil,
        description: JSString? = nil
    ) {
        self.id = id
        self.name = name
        self.dataType = dataType
        self.role = role
        self.kind = kind
        self.defaultAggregation = defaultAggregation
        self.geoRole = geoRole
        self.hidden = hidden
        self.aliases = aliases
        self.format = format
        self.description = description
    }

    init(object: inout ObjectDecoder) throws {
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        dataType = try object.decode("dataType")
        role = try object.decode("role")
        kind = try object.decode("kind")
        defaultAggregation = try object.decode("defaultAggregation")
        geoRole = try object.decodeIfPresent("geoRole")
        hidden = try object.boolIfPresent("hidden")
        aliases = try object.decodeRecordIfPresent("aliases")
        format = try object.stringIfPresent("format")
        description = try object.stringIfPresent("description")
    }

    /// The keys, for a field kind to add its own to
    func fields(source: String) -> OrderedRecord<JSONValue> {
        guard
            case .object(let record) = object([
                "id": .string(id), "name": .string(name), "dataType": dataType.json,
                "role": role.json, "kind": kind.json,
                "defaultAggregation": defaultAggregation.json, "geoRole": geoRole.optionalJSON,
                "hidden": hidden.optionalJSON, "aliases": aliases?.jsonRecord,
                "format": format.map { .string($0) },
                "description": description.map { .string($0) },
                "source": jsonString(source),
            ])
        else { fatalError("object() makes objects") }
        return record
    }
}

/// A column of the loaded table. `table` is unused in v1 (one table per data source).
public struct ColumnField: Hashable, Sendable {
    public var base: FieldBase
    public var column: JSString
    public var table: Id?

    public init(base: FieldBase, column: JSString, table: Id? = nil) {
        self.base = base
        self.column = column
        self.table = table
    }
}

/// A calculated field. Only the formula text is stored; the AST is derived by DMCalc. `dataType`,
/// `role` and `kind` are what the checker found when the formula was saved.
public struct CalcField: Hashable, Sendable {
    public var base: FieldBase
    public var formula: JSString

    public init(base: FieldBase, formula: JSString) {
        self.base = base
        self.formula = formula
    }
}

public struct FieldGroup: Hashable, Sendable {
    public var label: JSString
    public var members: [Scalar]

    public init(label: JSString, members: [Scalar]) {
        self.label = label
        self.members = members
    }
}

extension FieldGroup: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        label = try object.string("label")
        members = try object.decodeArray("members")
        try object.finish()
    }

    public var json: JSONValue { object(["label": .string(label), "members": members.jsonArray]) }
}

/// Static mapping from members to group labels. Members that aren't in a group keep their own
/// value, or go to "Other" when `includeOther` is on.
public struct GroupField: Hashable, Sendable {
    public var base: FieldBase
    public var of: Id
    public var groups: [FieldGroup]
    public var includeOther: Bool

    public init(base: FieldBase, of: Id, groups: [FieldGroup], includeOther: Bool) {
        self.base = base
        self.of = of
        self.groups = groups
        self.includeOther = includeOther
    }
}

/// Equal-width buckets of a numeric field: `FLOOR(x / size) * size`
public struct BinField: Hashable, Sendable {
    public var base: FieldBase
    public var of: Id
    public var size: ParameterOr<Double>

    public init(base: FieldBase, of: Id, size: ParameterOr<Double>) {
        self.base = base
        self.of = of
        self.size = size
    }
}

public enum SetCondition: Hashable, Sendable {
    case compare(CompareCondition)
    case formula(FormulaCondition)
}

extension SetCondition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var probe = try ObjectDecoder(json, path: path)
        switch try probe.discriminator("kind", among: ["compare", "formula"]) {
        case "compare": self = .compare(try CompareCondition(json: json, path: path))
        default: self = .formula(try FormulaCondition(json: json, path: path))
        }
    }

    public var json: JSONValue {
        switch self {
        case .compare(let value): value.json
        case .formula(let value): value.json
        }
    }
}

public enum SetCombination: String, StringEnum {
    case union, intersect, leftExcept, rightExcept
}

public struct CombinedSet: Hashable, Sendable {
    public var left: Id
    public var right: Id
    public var op: SetCombination

    public init(left: Id, right: Id, op: SetCombination) {
        self.left = left
        self.right = right
        self.op = op
    }
}

public enum SetDefinition: Hashable, Sendable {
    /// Hand-picked members
    case fixed(members: [Scalar])
    /// Members where an aggregate condition holds
    case condition(SetCondition)
    /// Top or bottom N members by an aggregate
    case topN(TopN)
    /// Two sets on the same field combined
    case combined(CombinedSet)
}

extension SetDefinition: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("kind", among: ["fixed", "condition", "topN", "combined"]) {
        case "fixed":
            self = .fixed(members: try object.decodeArray("members"))
        case "condition":
            self = .condition(try object.decode("condition"))
        case "topN":
            self = .topN(try TopN(object: &object))
        default:
            self = .combined(
                CombinedSet(
                    left: try object.id("left"), right: try object.id("right"),
                    op: try object.decode("op")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .fixed(let members):
            object(["kind": jsonString("fixed"), "members": members.jsonArray])
        case .condition(let condition):
            object(["kind": jsonString("condition"), "condition": condition.json])
        case .topN(let topN):
            tagged("kind", "topN", topN.fields)
        case .combined(let set):
            object([
                "kind": jsonString("combined"), "left": .string(set.left),
                "right": .string(set.right), "op": set.op.json,
            ])
        }
    }
}

/// A subset of one dimension's members. In the view it is a boolean In/Out dimension.
public struct SetField: Hashable, Sendable {
    public var base: FieldBase
    public var of: Id
    public var definition: SetDefinition

    public init(base: FieldBase, of: Id, definition: SetDefinition) {
        self.base = base
        self.of = of
        self.definition = definition
    }
}

public enum Field: Hashable, Sendable {
    case column(ColumnField)
    case calc(CalcField)
    case group(GroupField)
    case bin(BinField)
    case set(SetField)

    public var base: FieldBase {
        get {
            switch self {
            case .column(let field): field.base
            case .calc(let field): field.base
            case .group(let field): field.base
            case .bin(let field): field.base
            case .set(let field): field.base
            }
        }
        set {
            switch self {
            case .column(var field):
                field.base = newValue
                self = .column(field)
            case .calc(var field):
                field.base = newValue
                self = .calc(field)
            case .group(var field):
                field.base = newValue
                self = .group(field)
            case .bin(var field):
                field.base = newValue
                self = .bin(field)
            case .set(var field):
                field.base = newValue
                self = .set(field)
            }
        }
    }

    public var id: Id { base.id }
    public var name: JSString { base.name }
    public var dataType: DataType { base.dataType }
    public var role: Role { base.role }
    public var kind: Kind { base.kind }
    public var defaultAggregation: Aggregation { base.defaultAggregation }

    /// The data source field this one is made from (groups, bins and sets)
    public var of: Id? {
        switch self {
        case .group(let field): field.of
        case .bin(let field): field.of
        case .set(let field): field.of
        case .column, .calc: nil
        }
    }

    public var source: String {
        switch self {
        case .column: "column"
        case .calc: "calc"
        case .group: "group"
        case .bin: "bin"
        case .set: "set"
        }
    }
}

extension Field: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let source = try object.discriminator(
            "source", among: ["column", "calc", "group", "bin", "set"])
        let base = try FieldBase(object: &object)
        switch source {
        case "column":
            self = .column(
                ColumnField(
                    base: base, column: try object.string("column", nonEmpty: true),
                    table: try object.idIfPresent("table")))
        case "calc":
            self = .calc(CalcField(base: base, formula: try object.string("formula")))
        case "group":
            self = .group(
                GroupField(
                    base: base, of: try object.id("of"),
                    groups: try object.decodeArray("groups"),
                    includeOther: try object.bool("includeOther")))
        case "bin":
            guard let raw = object.raw("size") else {
                throw object.failure("size", "Invalid input: expected the key, but it is missing")
            }
            self = .bin(
                BinField(
                    base: base, of: try object.id("of"),
                    size: try .read(raw, path: path.appending("size"), rule: .positive)))
        default:
            self = .set(
                SetField(
                    base: base, of: try object.id("of"), definition: try object.decode("definition")
                ))
        }
        try object.finish()
    }

    public var json: JSONValue {
        var record = base.fields(source: source)
        switch self {
        case .column(let field):
            record["column"] = .string(field.column)
            record["table"] = field.table.map { .string($0) }
        case .calc(let field):
            record["formula"] = .string(field.formula)
        case .group(let field):
            record["of"] = .string(field.of)
            record["groups"] = field.groups.jsonArray
            record["includeOther"] = .bool(field.includeOther)
        case .bin(let field):
            record["of"] = .string(field.of)
            record["size"] = field.size.json
        case .set(let field):
            record["of"] = .string(field.of)
            record["definition"] = field.definition.json
        }
        return .object(record)
    }
}

/// Drill path, top level first. A field belongs to at most one hierarchy.
public struct Hierarchy: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var levels: [Id]

    public init(id: Id, name: JSString, levels: [Id]) {
        self.id = id
        self.name = name
        self.levels = levels
    }
}

extension Hierarchy: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        levels = try object.ids("levels", minimum: 2)
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "levels": .array(levels.map { .string($0) }),
        ])
    }
}

public struct PivotTransform: Hashable, Sendable {
    public var columns: [JSString]
    public var namesColumn: JSString
    public var valuesColumn: JSString

    public init(columns: [JSString], namesColumn: JSString, valuesColumn: JSString) {
        self.columns = columns
        self.namesColumn = namesColumn
        self.valuesColumn = valuesColumn
    }
}

public enum SplitKeep: Hashable, Sendable {
    case all
    case first(count: Int)
    case last(count: Int)
}

extension SplitKeep: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["all", "first", "last"]) {
        case "all": self = .all
        case "first": self = .first(count: try object.int("count", rule: .positiveInteger))
        default: self = .last(count: try object.int("count", rule: .positiveInteger))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .all: object(["mode": jsonString("all")])
        case .first(let count): object(["mode": jsonString("first"), "count": jsonNumber(count)])
        case .last(let count): object(["mode": jsonString("last"), "count": jsonNumber(count)])
        }
    }
}

public struct SplitTransform: Hashable, Sendable {
    public var column: JSString
    public var separator: JSString
    public var keep: SplitKeep
    public var into: [JSString]

    public init(column: JSString, separator: JSString, keep: SplitKeep, into: [JSString]) {
        self.column = column
        self.separator = separator
        self.keep = keep
        self.into = into
    }
}

/// Cleaning steps on the raw table. They never change the file itself.
public enum Transform: Hashable, Sendable {
    /// Columns to rows: the picked columns become a names column and a values column
    case pivot(PivotTransform)
    /// One text column to several columns at a separator
    case split(SplitTransform)
}

extension Transform: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("kind", among: ["pivot", "split"]) {
        case "pivot":
            self = .pivot(
                PivotTransform(
                    columns: try object.strings("columns", minimum: 2),
                    namesColumn: try object.string("namesColumn", nonEmpty: true),
                    valuesColumn: try object.string("valuesColumn", nonEmpty: true)))
        default:
            self = .split(
                SplitTransform(
                    column: try object.string("column", nonEmpty: true),
                    separator: try object.string("separator", nonEmpty: true),
                    keep: try object.decode("keep"),
                    into: try object.strings("into", minimum: 1, nonEmptyItems: true)))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .pivot(let value):
            object([
                "kind": jsonString("pivot"), "columns": .array(value.columns.map { .string($0) }),
                "namesColumn": .string(value.namesColumn),
                "valuesColumn": .string(value.valuesColumn),
            ])
        case .split(let value):
            object([
                "kind": jsonString("split"), "column": .string(value.column),
                "separator": .string(value.separator), "keep": value.keep.json,
                "into": .array(value.into.map { .string($0) }),
            ])
        }
    }
}

public enum FileFormat: String, StringEnum {
    case csv, parquet, json
}

public enum ServerMode: String, StringEnum {
    case live, extract
}

/// A file loaded into the app. `embedded`: its data travels inside a `.dmwx`.
public struct FileConnection: Hashable, Sendable {
    public var fileName: JSString
    public var format: FileFormat
    public var embedded: Bool

    public init(fileName: JSString, format: FileFormat, embedded: Bool) {
        self.fileName = fileName
        self.format = format
        self.embedded = embedded
    }
}

/// A database through a server
public struct ServerConnection: Hashable, Sendable {
    public var server: JSString
    public var database: JSString
    public var table: JSString
    public var mode: ServerMode

    public init(server: JSString, database: JSString, table: JSString, mode: ServerMode) {
        self.server = server
        self.database = database
        self.table = table
        self.mode = mode
    }
}

public enum Connection: Hashable, Sendable {
    case file(FileConnection)
    case server(ServerConnection)
}

extension Connection: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("kind", among: ["file", "server"]) {
        case "file":
            self = .file(
                FileConnection(
                    fileName: try object.string("fileName", nonEmpty: true),
                    format: try object.decode("format"), embedded: try object.bool("embedded")))
        default:
            self = .server(
                ServerConnection(
                    server: try object.string("server", nonEmpty: true),
                    database: try object.string("database", nonEmpty: true),
                    table: try object.string("table", nonEmpty: true),
                    mode: try object.decode("mode")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .file(let value):
            object([
                "kind": jsonString("file"), "fileName": .string(value.fileName),
                "format": value.format.json, "embedded": .bool(value.embedded),
            ])
        case .server(let value):
            object([
                "kind": jsonString("server"), "server": .string(value.server),
                "database": .string(value.database), "table": .string(value.table),
                "mode": value.mode.json,
            ])
        }
    }
}

public struct DataSource: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var connection: Connection
    /// Step 1: applied when the table is loaded. Changing them means reloading.
    public var extractFilters: [SourceFilter]
    /// Step 2: applied to every sheet on this data source
    public var dataSourceFilters: [SourceFilter]
    public var transforms: [Transform]
    /// Columns, calcs, groups, bins and sets share one namespace
    public var fields: [Field]
    public var hierarchies: [Hierarchy]
    /// First day of the week for week parts, truncations and relative date filters
    public var weekStart: WeekStart

    public init(
        id: Id, name: JSString, connection: Connection, extractFilters: [SourceFilter] = [],
        dataSourceFilters: [SourceFilter] = [], transforms: [Transform] = [], fields: [Field],
        hierarchies: [Hierarchy] = [], weekStart: WeekStart
    ) {
        self.id = id
        self.name = name
        self.connection = connection
        self.extractFilters = extractFilters
        self.dataSourceFilters = dataSourceFilters
        self.transforms = transforms
        self.fields = fields
        self.hierarchies = hierarchies
        self.weekStart = weekStart
    }
}

extension DataSource: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        connection = try object.decode("connection")
        extractFilters = try object.decodeArray("extractFilters")
        dataSourceFilters = try object.decodeArray("dataSourceFilters")
        transforms = try object.decodeArray("transforms")
        fields = try object.decodeArray("fields")
        hierarchies = try object.decodeArray("hierarchies")
        weekStart = try object.decode("weekStart")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "connection": connection.json,
            "extractFilters": extractFilters.jsonArray,
            "dataSourceFilters": dataSourceFilters.jsonArray, "transforms": transforms.jsonArray,
            "fields": fields.jsonArray, "hierarchies": hierarchies.jsonArray,
            "weekStart": weekStart.json,
        ])
    }
}
