import DMCore

// Worksheets (port of src/spec/sheet.ts): shelves of pills, the Marks card, sorting, totals and
// options. The table algebra is never stored; the compiler derives it from the ordered shelves.

public struct FieldSort: Hashable, Sendable {
    public var field: Id
    public var aggregation: Aggregation
    public var direction: SortDirection

    public init(field: Id, aggregation: Aggregation, direction: SortDirection) {
        self.field = field
        self.aggregation = aggregation
        self.direction = direction
    }

    init(object: inout ObjectDecoder) throws {
        field = try object.id("field")
        aggregation = try object.decode("aggregation")
        direction = try object.decode("direction")
    }
}

/// How a dimension pill orders its members
public enum Sort: Hashable, Sendable {
    case dataSource
    case alphabetic(direction: SortDirection)
    /// By an aggregate over the whole view
    case field(FieldSort)
    /// By an aggregate, separately inside each outer header
    case nested(FieldSort)
    case manual(values: [Scalar])
}

extension Sort: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator(
            "by", among: ["dataSource", "alphabetic", "field", "nested", "manual"])
        {
        case "dataSource": self = .dataSource
        case "alphabetic": self = .alphabetic(direction: try object.decode("direction"))
        case "field": self = .field(try FieldSort(object: &object))
        case "nested": self = .nested(try FieldSort(object: &object))
        default: self = .manual(values: try object.decodeArray("values"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        func sort(_ by: String, _ value: FieldSort) -> JSONValue {
            object([
                "by": jsonString(by), "field": .string(value.field),
                "aggregation": value.aggregation.json, "direction": value.direction.json,
            ])
        }
        switch self {
        case .dataSource: return object(["by": jsonString("dataSource")])
        case .alphabetic(let direction):
            return object(["by": jsonString("alphabetic"), "direction": direction.json])
        case .field(let value): return sort("field", value)
        case .nested(let value): return sort("nested", value)
        case .manual(let values):
            return object(["by": jsonString("manual"), "values": values.jsonArray])
        }
    }
}

/// A continuous pill that shares one pane with the continuous pill before it on the same shelf,
/// with its axis on the other side (dual axis)
public struct DualAxis: Hashable, Sendable {
    public var synchronized: Bool

    public init(synchronized: Bool) {
        self.synchronized = synchronized
    }
}

extension DualAxis: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        synchronized = try object.bool("synchronized")
        try object.finish()
    }

    public var json: JSONValue { object(["synchronized": .bool(synchronized)]) }
}

/// A field placed somewhere on a sheet. Unset role, kind and aggregation fall back to the
/// field's defaults (see `resolvePill`). The id is stable while the pill moves around.
public struct Pill: Hashable, Sendable {
    public var id: Id
    public var field: Id
    public var role: Role?
    public var kind: Kind?
    /// Only used when the pill acts as a measure
    public var aggregation: Aggregation?
    /// Only for date and datetime fields
    public var date: DateOption?
    public var tableCalc: TableCalc?
    public var sort: Sort?
    /// "Hide": members drawn as if absent. Render level only, not a filter.
    public var hiddenValues: [Scalar]?
    /// Show a subtotal for each member of this dimension
    public var subtotals: Bool?
    public var dualAxis: DualAxis?

    public init(
        id: Id, field: Id, role: Role? = nil, kind: Kind? = nil, aggregation: Aggregation? = nil,
        date: DateOption? = nil, tableCalc: TableCalc? = nil, sort: Sort? = nil,
        hiddenValues: [Scalar]? = nil, subtotals: Bool? = nil, dualAxis: DualAxis? = nil
    ) {
        self.id = id
        self.field = field
        self.role = role
        self.kind = kind
        self.aggregation = aggregation
        self.date = date
        self.tableCalc = tableCalc
        self.sort = sort
        self.hiddenValues = hiddenValues
        self.subtotals = subtotals
        self.dualAxis = dualAxis
    }
}

extension Pill: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        field = try object.id("field")
        role = try object.decodeIfPresent("role")
        kind = try object.decodeIfPresent("kind")
        aggregation = try object.decodeIfPresent("aggregation")
        date = try object.decodeIfPresent("date")
        tableCalc = try object.decodeIfPresent("tableCalc")
        sort = try object.decodeIfPresent("sort")
        hiddenValues = try object.decodeArrayIfPresent("hiddenValues")
        subtotals = try object.boolIfPresent("subtotals")
        dualAxis = try object.decodeIfPresent("dualAxis")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "field": .string(field), "role": role.optionalJSON,
            "kind": kind.optionalJSON, "aggregation": aggregation.optionalJSON,
            "date": date.optionalJSON, "tableCalc": tableCalc.optionalJSON,
            "sort": sort.optionalJSON,
            "hiddenValues": hiddenValues?.jsonArray, "subtotals": subtotals.optionalJSON,
            "dualAxis": dualAxis.optionalJSON,
        ])
    }
}

public enum MarkType: String, StringEnum {
    case auto, bar, line, area, square, circle, shape, text, map, pie, gantt, polygon
}

public struct Encodings: Hashable, Sendable {
    public var color: Pill?
    public var size: Pill?
    /// Discrete pills only. Shown for the shape mark.
    public var shape: Pill?
    /// Order in which points join. Line and polygon only.
    public var path: Pill?
    /// Slice size. Pie only.
    public var angle: Pill?
    public var label: [Pill]
    public var detail: [Pill]
    public var tooltip: [Pill]

    public init(
        color: Pill? = nil, size: Pill? = nil, shape: Pill? = nil, path: Pill? = nil,
        angle: Pill? = nil, label: [Pill] = [], detail: [Pill] = [], tooltip: [Pill] = []
    ) {
        self.color = color
        self.size = size
        self.shape = shape
        self.path = path
        self.angle = angle
        self.label = label
        self.detail = detail
        self.tooltip = tooltip
    }
}

extension Encodings: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        color = try object.decodeIfPresent("color")
        size = try object.decodeIfPresent("size")
        shape = try object.decodeIfPresent("shape")
        self.path = try object.decodeIfPresent("path")
        angle = try object.decodeIfPresent("angle")
        label = try object.decodeArray("label")
        detail = try object.decodeArray("detail")
        tooltip = try object.decodeArray("tooltip")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "color": color.optionalJSON, "size": size.optionalJSON, "shape": shape.optionalJSON,
            "path": path.optionalJSON, "angle": angle.optionalJSON, "label": label.jsonArray,
            "detail": detail.jsonArray, "tooltip": tooltip.jsonArray,
        ])
    }
}

/// The single-slot encodings, in the order the web code visits them
public enum SingleEncoding: String, CaseIterable, Sendable {
    case color, size, shape, path, angle
}

/// The encodings that hold a list of pills
public enum ListEncoding: String, CaseIterable, Sendable {
    case label, detail, tooltip
}

public enum EncodingName: Hashable, Sendable {
    case single(SingleEncoding)
    case list(ListEncoding)

    public init?(_ name: String) {
        if let single = SingleEncoding(rawValue: name) {
            self = .single(single)
        } else if let list = ListEncoding(rawValue: name) {
            self = .list(list)
        } else {
            return nil
        }
    }

    public var name: String {
        switch self {
        case .single(let encoding): encoding.rawValue
        case .list(let encoding): encoding.rawValue
        }
    }

    public var isSingle: Bool {
        if case .single = self { return true }
        return false
    }
}

/// One Marks card. The first layer has no `pillId` and is the card for every measure (the "All"
/// tab). A layer with `pillId` is the whole card for that one Rows/Columns measure, which is how
/// two dual-axis measures get different mark types.
public struct MarksLayer: Hashable, Sendable {
    public var id: Id
    public var pillId: Id?
    public var markType: MarkType
    public var encodings: Encodings

    public init(id: Id, pillId: Id? = nil, markType: MarkType, encodings: Encodings) {
        self.id = id
        self.pillId = pillId
        self.markType = markType
        self.encodings = encodings
    }
}

extension MarksLayer: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        pillId = try object.idIfPresent("pillId")
        markType = try object.decode("markType")
        encodings = try object.decode("encodings")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "pillId": pillId.map { .string($0) }, "markType": markType.json,
            "encodings": encodings.json,
        ])
    }
}

public enum GrandTotalSide: String, StringEnum {
    case left, right
}

public enum ColumnTotalSide: String, StringEnum {
    case top, bottom
}

public enum TotalsUsing: String, StringEnum {
    case automatic, sum, avg, min, max
}

public struct Totals: Hashable, Sendable {
    /// A total for each row, drawn as an extra column
    public var rowGrandTotals: Bool
    /// A total for each column, drawn as an extra row
    public var columnGrandTotals: Bool
    public var rowGrandTotalsAt: GrandTotalSide
    public var columnGrandTotalsAt: ColumnTotalSide
    /// `automatic` re-aggregates the underlying rows; the others aggregate the marks
    public var using: TotalsUsing

    public init(
        rowGrandTotals: Bool, columnGrandTotals: Bool, rowGrandTotalsAt: GrandTotalSide,
        columnGrandTotalsAt: ColumnTotalSide, using: TotalsUsing
    ) {
        self.rowGrandTotals = rowGrandTotals
        self.columnGrandTotals = columnGrandTotals
        self.rowGrandTotalsAt = rowGrandTotalsAt
        self.columnGrandTotalsAt = columnGrandTotalsAt
        self.using = using
    }
}

extension Totals: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        rowGrandTotals = try object.bool("rowGrandTotals")
        columnGrandTotals = try object.bool("columnGrandTotals")
        rowGrandTotalsAt = try object.decode("rowGrandTotalsAt")
        columnGrandTotalsAt = try object.decode("columnGrandTotalsAt")
        using = try object.decode("using")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "rowGrandTotals": .bool(rowGrandTotals), "columnGrandTotals": .bool(columnGrandTotals),
            "rowGrandTotalsAt": rowGrandTotalsAt.json,
            "columnGrandTotalsAt": columnGrandTotalsAt.json,
            "using": using.json,
        ])
    }
}

public enum StackMode: String, StringEnum {
    case auto, on, off
}

public struct SheetOptions: Hashable, Sendable {
    /// Pad missing combinations of discrete row/column members (cross instead of nest)
    public var showEmptyRows: Bool
    public var showEmptyColumns: Bool
    /// `auto` stacks bars and areas, not the rest
    public var stack: StackMode
    /// Off: one mark per row, no aggregation
    public var aggregateMeasures: Bool

    public init(
        showEmptyRows: Bool, showEmptyColumns: Bool, stack: StackMode, aggregateMeasures: Bool
    ) {
        self.showEmptyRows = showEmptyRows
        self.showEmptyColumns = showEmptyColumns
        self.stack = stack
        self.aggregateMeasures = aggregateMeasures
    }
}

extension SheetOptions: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        showEmptyRows = try object.bool("showEmptyRows")
        showEmptyColumns = try object.bool("showEmptyColumns")
        stack = try object.decode("stack")
        aggregateMeasures = try object.bool("aggregateMeasures")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "showEmptyRows": .bool(showEmptyRows), "showEmptyColumns": .bool(showEmptyColumns),
            "stack": stack.json, "aggregateMeasures": .bool(aggregateMeasures),
        ])
    }
}

public struct Sheet: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var dataSourceId: Id
    /// Ordered left to right, outer to inner
    public var columns: [Pill]
    public var rows: [Pill]
    public var pages: [Pill]
    public var filters: [Filter]
    /// The measures that make up Measure Values, in order
    public var measureValues: [Pill]
    /// At least one: the first is the "All" card
    public var layers: [MarksLayer]
    public var options: SheetOptions
    public var totals: Totals
    public var analytics: [AnalyticsItem]

    public init(
        id: Id, name: JSString, dataSourceId: Id, columns: [Pill], rows: [Pill], pages: [Pill],
        filters: [Filter], measureValues: [Pill], layers: [MarksLayer], options: SheetOptions,
        totals: Totals, analytics: [AnalyticsItem]
    ) {
        self.id = id
        self.name = name
        self.dataSourceId = dataSourceId
        self.columns = columns
        self.rows = rows
        self.pages = pages
        self.filters = filters
        self.measureValues = measureValues
        self.layers = layers
        self.options = options
        self.totals = totals
        self.analytics = analytics
    }
}

extension Sheet: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        dataSourceId = try object.id("dataSourceId")
        columns = try object.decodeArray("columns")
        rows = try object.decodeArray("rows")
        pages = try object.decodeArray("pages")
        filters = try object.decodeArray("filters")
        measureValues = try object.decodeArray("measureValues")
        layers = try object.decodeArray("layers", minimum: 1)
        options = try object.decode("options")
        totals = try object.decode("totals")
        analytics = try object.decodeArray("analytics")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "dataSourceId": .string(dataSourceId),
            "columns": columns.jsonArray, "rows": rows.jsonArray, "pages": pages.jsonArray,
            "filters": filters.jsonArray, "measureValues": measureValues.jsonArray,
            "layers": layers.jsonArray, "options": options.json, "totals": totals.json,
            "analytics": analytics.jsonArray,
        ])
    }
}

/// The shelves that hold pills in a list
public enum ShelfName: String, CaseIterable, Sendable {
    case columns, rows, pages, measureValues
}
