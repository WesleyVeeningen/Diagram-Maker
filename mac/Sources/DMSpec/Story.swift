import DMCore

// Stories (port of src/spec/story.ts): a sequence of story points, each one a sheet or dashboard
// with a caption and the view state laid over it.

/// What the navigator above the canvas shows for each point
public enum NavigatorStyle: String, StringEnum {
    case captions, numbers, dots, arrows
}

/// The filters of one sheet, as a patch over that sheet's own filters: filters it changed or
/// added (by id) and filters it took away. A filter the point doesn't touch follows the sheet.
public struct FilterPatch: Hashable, Sendable {
    public var set: [Filter]
    public var removed: [Id]

    public init(set: [Filter], removed: [Id]) {
        self.set = set
        self.removed = removed
    }
}

extension FilterPatch: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        set = try object.decodeArray("set")
        removed = try object.ids("removed")
        try object.finish()
    }

    public var json: JSONValue {
        object(["set": set.jsonArray, "removed": .array(removed.map { .string($0) })])
    }
}

public struct HighlightField: Hashable, Sendable {
    public var field: Id
    public var date: DateOption?
    public var dataType: DataType

    public init(field: Id, date: DateOption? = nil, dataType: DataType) {
        self.field = field
        self.date = date
        self.dataType = dataType
    }
}

extension HighlightField: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        field = try object.id("field")
        date = try object.decodeIfPresent("date")
        dataType = try object.decode("dataType")
        try object.finish()
    }

    public var json: JSONValue {
        object(["field": .string(field), "date": date.optionalJSON, "dataType": dataType.json])
    }
}

/// A highlight action's match
public struct HighlightMatch: Hashable, Sendable {
    public var fields: [HighlightField]
    public var tuples: [[Scalar]]
    public var part: DatePart?

    public init(fields: [HighlightField], tuples: [[Scalar]], part: DatePart? = nil) {
        self.fields = fields
        self.tuples = tuples
        self.part = part
    }
}

extension HighlightMatch: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        fields = try object.decodeArray("fields")
        guard let raw = object.raw("tuples") else {
            throw object.failure("tuples", "Invalid input: expected the key, but it is missing")
        }
        let tuplesPath = path.appending("tuples")
        tuples = try readArray(raw, path: tuplesPath).enumerated().map { index, row in
            try decodeArray(row, path: tuplesPath.appending(index))
        }
        part = try object.decodeIfPresent("part")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "fields": fields.jsonArray, "tuples": .array(tuples.map { $0.jsonArray }),
            "part": part.optionalJSON,
        ])
    }
}

extension Array: SpecCodable where Element: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        self = try decodeArray(json, path: path)
    }

    public var json: JSONValue { .array(map(\.json)) }
}

extension OrderedRecord: SpecCodable where Value: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        self = try decodeRecord(json, path: path, nonEmptyKeys: false)
    }

    public var json: JSONValue { jsonRecord }
}

/// The view state a point lays over the workbook. Only what differs from the workbook is kept,
/// so editing a sheet still changes every point that shows it.
public struct PointState: Hashable, Sendable {
    /// Per sheet id
    public var filters: OrderedRecord<FilterPatch>
    /// Per parameter id: the value while this point shows
    public var parameters: OrderedRecord<Scalar>
    /// Per target sheet id: the highlight actions that are on
    public var highlights: OrderedRecord<[HighlightMatch]>
    /// Per data source id, then set field id: the members a set action picked
    public var sets: OrderedRecord<OrderedRecord<SetDefinition>>

    public init(
        filters: OrderedRecord<FilterPatch> = OrderedRecord(),
        parameters: OrderedRecord<Scalar> = OrderedRecord(),
        highlights: OrderedRecord<[HighlightMatch]> = OrderedRecord(),
        sets: OrderedRecord<OrderedRecord<SetDefinition>> = OrderedRecord()
    ) {
        self.filters = filters
        self.parameters = parameters
        self.highlights = highlights
        self.sets = sets
    }
}

extension PointState: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        filters = try object.decodeRecord("filters", nonEmptyKeys: true)
        parameters = try object.decodeRecord("parameters", nonEmptyKeys: true)
        highlights = try object.decodeRecord("highlights", nonEmptyKeys: true)
        // Two levels of records, each keyed by an id
        let setsPath = path.appending("sets")
        guard let raw = object.raw("sets") else {
            throw object.failure("sets", "Invalid input: expected the key, but it is missing")
        }
        let outer: OrderedRecord<JSONValue> = try {
            guard case .object(let record) = raw else {
                throw SpecDecodingError(
                    path: setsPath, message: "Expected an object, received \(raw.kind)")
            }
            return record
        }()
        var sets = OrderedRecord<OrderedRecord<SetDefinition>>()
        for entry in outer {
            let entryPath = setsPath.appending(entry.key)
            if entry.key.isEmpty {
                throw SpecDecodingError(
                    path: setsPath,
                    message: "Invalid key in record: expected a string with at least 1 character")
            }
            sets[entry.key] = try decodeRecord(entry.value, path: entryPath, nonEmptyKeys: true)
        }
        self.sets = sets
        try object.finish()
    }

    public var json: JSONValue {
        var setsRecord = OrderedRecord<JSONValue>()
        for entry in sets { setsRecord[entry.key] = entry.value.jsonRecord }
        return object([
            "filters": filters.jsonRecord, "parameters": parameters.jsonRecord,
            "highlights": highlights.jsonRecord, "sets": .object(setsRecord),
        ])
    }
}

public struct StoryPoint: Hashable, Sendable {
    public var id: Id
    /// The sheet or dashboard it shows. A story never shows another story.
    public var target: Id
    public var caption: JSString
    public var state: PointState

    public init(id: Id, target: Id, caption: JSString, state: PointState) {
        self.id = id
        self.target = target
        self.caption = caption
        self.state = state
    }
}

extension StoryPoint: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        target = try object.id("target")
        caption = try object.string("caption")
        state = try object.decode("state")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "target": .string(target), "caption": .string(caption),
            "state": state.json,
        ])
    }
}

public struct Story: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    /// The story's name as a title above the navigator
    public var showTitle: Bool
    /// Like a dashboard's; a dashboard inside a point is fitted into it
    public var size: DashboardSize
    public var navigator: NavigatorStyle
    public var points: [StoryPoint]

    public init(
        id: Id, name: JSString, showTitle: Bool, size: DashboardSize, navigator: NavigatorStyle,
        points: [StoryPoint]
    ) {
        self.id = id
        self.name = name
        self.showTitle = showTitle
        self.size = size
        self.navigator = navigator
        self.points = points
    }
}

extension Story: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        showTitle = try object.bool("showTitle")
        size = try object.decode("size")
        navigator = try object.decode("navigator")
        points = try object.decodeArray("points")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "showTitle": .bool(showTitle),
            "size": size.json, "navigator": navigator.json, "points": points.jsonArray,
        ])
    }
}
