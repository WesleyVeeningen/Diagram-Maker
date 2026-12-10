import DMCore

// Table calculations (port of src/spec/tableCalc.ts): quick table calcs and their "compute
// using" (addressing).

public enum WindowAggregation: String, StringEnum {
    case sum, avg, min, max
}

public enum RelativeTo: String, StringEnum {
    case previous, next, first, last
}

public enum RankVariant: String, StringEnum {
    case competition, modified, dense, unique
}

public struct MovingCalc: Hashable, Sendable {
    public var aggregation: WindowAggregation
    public var previous: Int
    public var next: Int
    public var includeCurrent: Bool

    public init(aggregation: WindowAggregation, previous: Int, next: Int, includeCurrent: Bool) {
        self.aggregation = aggregation
        self.previous = previous
        self.next = next
        self.includeCurrent = includeCurrent
    }
}

/// The quick table calcs from the pill menu
public enum QuickTableCalc: Hashable, Sendable {
    case runningTotal(aggregation: WindowAggregation)
    case difference(relativeTo: RelativeTo)
    case percentDifference(relativeTo: RelativeTo)
    case percentOfTotal
    case rank(direction: SortDirection, variant: RankVariant)
    case percentile(direction: SortDirection)
    case movingCalc(MovingCalc)
}

extension QuickTableCalc: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let type = try object.discriminator(
            "type",
            among: [
                "runningTotal", "difference", "percentDifference", "percentOfTotal", "rank",
                "percentile", "movingCalc",
            ])
        switch type {
        case "runningTotal": self = .runningTotal(aggregation: try object.decode("aggregation"))
        case "difference": self = .difference(relativeTo: try object.decode("relativeTo"))
        case "percentDifference":
            self = .percentDifference(relativeTo: try object.decode("relativeTo"))
        case "percentOfTotal": self = .percentOfTotal
        case "rank":
            self = .rank(
                direction: try object.decode("direction"), variant: try object.decode("variant"))
        case "percentile": self = .percentile(direction: try object.decode("direction"))
        default:
            self = .movingCalc(
                MovingCalc(
                    aggregation: try object.decode("aggregation"),
                    previous: try object.int("previous", rule: .nonNegativeInteger),
                    next: try object.int("next", rule: .nonNegativeInteger),
                    includeCurrent: try object.bool("includeCurrent")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .runningTotal(let aggregation):
            object(["type": jsonString("runningTotal"), "aggregation": aggregation.json])
        case .difference(let relativeTo):
            object(["type": jsonString("difference"), "relativeTo": relativeTo.json])
        case .percentDifference(let relativeTo):
            object(["type": jsonString("percentDifference"), "relativeTo": relativeTo.json])
        case .percentOfTotal:
            object(["type": jsonString("percentOfTotal")])
        case .rank(let direction, let variant):
            object([
                "type": jsonString("rank"), "direction": direction.json, "variant": variant.json,
            ])
        case .percentile(let direction):
            object(["type": jsonString("percentile"), "direction": direction.json])
        case .movingCalc(let calc):
            object([
                "type": jsonString("movingCalc"), "aggregation": calc.aggregation.json,
                "previous": jsonNumber(calc.previous), "next": jsonNumber(calc.next),
                "includeCurrent": .bool(calc.includeCurrent),
            ])
        }
    }
}

/// Table/Pane/Cell shorthands follow the shelves: they are resolved against the current layout
/// when the sheet compiles, so moving a pill changes what they address.
public enum LayoutAddressing: String, StringEnum {
    case tableAcross, tableDown, tableAcrossThenDown, tableDownThenAcross
    case paneAcross, paneDown, paneAcrossThenDown, paneDownThenAcross
    case cell
}

public struct AddressingSort: Hashable, Sendable {
    public var field: Id
    public var aggregation: Aggregation
    public var direction: SortDirection

    public init(field: Id, aggregation: Aggregation, direction: SortDirection) {
        self.field = field
        self.aggregation = aggregation
        self.direction = direction
    }
}

extension AddressingSort: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        field = try object.id("field")
        aggregation = try object.decode("aggregation")
        direction = try object.decode("direction")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "field": .string(field), "aggregation": aggregation.json, "direction": direction.json,
        ])
    }
}

/// "Specific Dimensions", stored by value (field and date option) so it survives rearranging
/// the shelves. Every view dimension not in `fields` partitions.
public struct SpecificAddressing: Hashable, Sendable {
    public var fields: [DimRef]
    public var atLevel: DimRef?
    public var restartEvery: DimRef?
    public var sort: AddressingSort?

    public init(
        fields: [DimRef], atLevel: DimRef? = nil, restartEvery: DimRef? = nil,
        sort: AddressingSort? = nil
    ) {
        self.fields = fields
        self.atLevel = atLevel
        self.restartEvery = restartEvery
        self.sort = sort
    }
}

/// "Compute using"
public enum Addressing: Hashable, Sendable {
    case layout(LayoutAddressing)
    case specific(SpecificAddressing)
}

extension Addressing: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let using = try object.discriminator(
            "using", among: ["specific"] + LayoutAddressing.allCases.map(\.rawValue))
        if using == "specific" {
            self = .specific(
                SpecificAddressing(
                    fields: try object.decodeArray("fields"),
                    atLevel: try object.decodeIfPresent("atLevel"),
                    restartEvery: try object.decodeIfPresent("restartEvery"),
                    sort: try object.decodeIfPresent("sort")))
        } else {
            self = .layout(LayoutAddressing(rawValue: using)!)
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .layout(let layout):
            object(["using": jsonString(layout.rawValue)])
        case .specific(let specific):
            object([
                "using": jsonString("specific"), "fields": specific.fields.jsonArray,
                "atLevel": specific.atLevel.optionalJSON,
                "restartEvery": specific.restartEvery.optionalJSON,
                "sort": specific.sort.optionalJSON,
            ])
        }
    }
}

/// A table calc on a pill. Without `quick`, the pill's field is itself a calculated field that
/// uses table calc functions (RUNNING_SUM, WINDOW_AVG, ...) and this only says how to address it.
/// `nested` holds the addressing of table calc fields referenced inside that formula.
public struct TableCalc: Hashable, Sendable {
    public var quick: QuickTableCalc?
    public var compute: Addressing
    public var nested: OrderedRecord<Addressing>?

    public init(
        quick: QuickTableCalc? = nil, compute: Addressing, nested: OrderedRecord<Addressing>? = nil
    ) {
        self.quick = quick
        self.compute = compute
        self.nested = nested
    }
}

extension TableCalc: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        quick = try object.decodeIfPresent("quick")
        compute = try object.decode("compute")
        nested = try object.decodeRecordIfPresent("nested", nonEmptyKeys: true)
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "quick": quick.optionalJSON, "compute": compute.json,
            "nested": nested?.jsonRecord,
        ])
    }
}
