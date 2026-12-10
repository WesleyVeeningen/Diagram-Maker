import DMCore

// Opening files written by older versions (port of src/spec/migrate.ts). Each migration lifts
// raw JSON exactly one version up. They run in order until the file is at `currentVersion`, then
// the result is decoded as the current workbook.
//
// Never edit a migration once it has shipped: files out there depend on it. Fix forward with a
// new one instead.

/// One step of the registry. Same shape as the web's `Migration`: `up` works on the raw JSON
/// value, and the optional hooks run after `up` on every place the file keeps a `Filter` or a
/// `SetDefinition`, so a migration that changes one can't miss a copy.
public struct Migration: Sendable {
    public var from: Int
    public var to: Int
    public var up: @Sendable (JSONValue) throws -> JSONValue
    public var filter: (@Sendable (JSONValue) throws -> JSONValue)?
    public var setDefinition: (@Sendable (JSONValue) throws -> JSONValue)?

    public init(
        from: Int, to: Int, up: @escaping @Sendable (JSONValue) throws -> JSONValue,
        filter: (@Sendable (JSONValue) throws -> JSONValue)? = nil,
        setDefinition: (@Sendable (JSONValue) throws -> JSONValue)? = nil
    ) {
        self.from = from
        self.to = to
        self.up = up
        self.filter = filter
        self.setDefinition = setDefinition
    }
}

/// The real registry. Empty while 1 is the only version: a v1 file is opened as is.
public let migrations: [Migration] = []

/// Why a file can't be lifted to the current version: from a newer app, a step is missing, or the
/// result doesn't match the spec. The message is what the user reads.
public struct MigrationError: Error, Hashable, Sendable, CustomStringConvertible {
    public var message: String
    /// Where in the file the problem is, when it is about one place
    public var path: JSONPath

    public init(_ message: String, path: JSONPath = .root) {
        self.message = message
        self.path = path
    }

    public var description: String { message }
}

// Where a path step goes: a key, every item of an array, or every value of a record
private enum Step {
    case key(String)
    case items
    case values
}

// The paths below are where the current version keeps these shapes. A version that moves them
// must key the tables by version instead of editing them, or the hooks of migrations that
// already shipped would look in the wrong place.

/// Filters: on sheets, and in the patches story points lay over sheets
private let filterPaths: [[Step]] = [
    [.key("sheets"), .items, .key("filters"), .items],
    [
        .key("stories"), .items, .key("points"), .items, .key("state"), .key("filters"), .values,
        .key("set"), .items,
    ],
]

/// Set definitions: on set fields, and the members story points pick (per data source, per set
/// field). Only set fields have a `definition`.
private let setDefinitionPaths: [[Step]] = [
    [.key("dataSources"), .items, .key("fields"), .items, .key("definition")],
    [
        .key("stories"), .items, .key("points"), .items, .key("state"), .key("sets"), .values,
        .values,
    ],
]

/// Files from before the version field existed are version 0
private func readVersion(_ raw: JSONValue) throws -> Double {
    guard case .object(let record) = raw else {
        throw MigrationError("A workbook must be a JSON object")
    }
    guard let version = record["version"] else { return 0 }
    guard case .number(let number) = version, number.isFinite, number == number.rounded(),
        number >= 0
    else {
        throw MigrationError("\"\(javaScriptText(of: version))\" is not a valid workbook version")
    }
    return number
}

/// `value` with `lift` applied to whatever `path` leads to. Parts that aren't there, or have
/// another shape, are left alone: decoding after the migrations reports them.
private func mapAt(
    _ value: JSONValue, _ path: ArraySlice<Step>, _ lift: (JSONValue) throws -> JSONValue
) rethrows -> JSONValue {
    guard let step = path.first else { return try lift(value) }
    let rest = path.dropFirst()
    switch step {
    case .items:
        guard case .array(let items) = value else { return value }
        return .array(try items.map { try mapAt($0, rest, lift) })
    case .values:
        guard case .object(let record) = value else { return value }
        var copy = record
        for entry in record { copy[entry.key] = try mapAt(entry.value, rest, lift) }
        return .object(copy)
    case .key(let key):
        guard case .object(var record) = value, let inner = record[key] else { return value }
        record[key] = try mapAt(inner, rest, lift)
        return .object(record)
    }
}

private func liftAll(
    _ value: JSONValue, _ paths: [[Step]], _ lift: (JSONValue) throws -> JSONValue
) rethrows -> JSONValue {
    try paths.reduce(value) { try mapAt($0, $1[...], lift) }
}

/// Parsed JSON of any known version to a valid current `Workbook`. Throws `MigrationError` when
/// the file is from a newer app, a migration step is missing, or the result doesn't match the
/// spec. `registry` is only swapped out by tests.
public func migrate(_ raw: JSONValue, registry: [Migration] = migrations) throws -> Workbook {
    var version = try readVersion(raw)
    if version > Double(currentVersion) {
        throw MigrationError(
            "This workbook was saved by a newer version (file version \(jsString(version)), this app reads up to \(currentVersion))"
        )
    }

    var current = raw
    while version < Double(currentVersion) {
        guard let step = registry.first(where: { Double($0.from) == version }) else {
            throw MigrationError("No migration from version \(jsString(version))")
        }
        guard step.to == step.from + 1 else {
            throw MigrationError("Migration from \(step.from) must go to \(step.from + 1)")
        }
        current = try step.up(current)
        if let filter = step.filter { current = try liftAll(current, filterPaths, filter) }
        if let setDefinition = step.setDefinition {
            current = try liftAll(current, setDefinitionPaths, setDefinition)
        }
        version = Double(step.to)
    }

    do {
        return try Workbook(json: current)
    } catch let error as SpecDecodingError {
        throw MigrationError(
            "The workbook doesn't match the spec: \(error.path): \(error.message)", path: error.path
        )
    }
}

/// `String(value)` for the values a version field can hold, for the message
func javaScriptText(of value: JSONValue) -> String {
    switch value {
    case .null: "null"
    case .bool(let flag): flag ? "true" : "false"
    case .number(let number): jsString(number)
    case .string(let text): text.string
    case .array(let items):
        items.map { item in
            if case .null = item { return "" }
            return javaScriptText(of: item)
        }.joined(separator: ",")
    case .object: "[object Object]"
    }
}
