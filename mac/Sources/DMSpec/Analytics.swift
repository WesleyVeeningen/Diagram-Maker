import DMCore

// Analytics pane items (port of src/spec/analytics.ts): reference lines, bands, distributions,
// box plots, trend lines, forecasts and clusters.

/// Table = one per axis, pane = one per pane, cell = one per cell
public enum AnalyticsScope: String, StringEnum {
    case table, pane, cell
}

public enum Computation: String, StringEnum {
    case total, sum, min, max, avg, median
}

public struct MeasureValue: Hashable, Sendable {
    public var field: Id
    public var aggregation: Aggregation
    public var computation: Computation

    public init(field: Id, aggregation: Aggregation, computation: Computation) {
        self.field = field
        self.aggregation = aggregation
        self.computation = computation
    }
}

/// Where a line's value comes from
public enum AnalyticsValue: Hashable, Sendable {
    case constant(Double)
    case parameter(Id)
    case measure(MeasureValue)
}

extension AnalyticsValue: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("source", among: ["constant", "parameter", "measure"]) {
        case "constant": self = .constant(try object.double("value"))
        case "parameter": self = .parameter(try object.id("parameter"))
        default:
            self = .measure(
                MeasureValue(
                    field: try object.id("field"), aggregation: try object.decode("aggregation"),
                    computation: try object.decode("computation")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .constant(let value):
            object(["source": jsonString("constant"), "value": .number(value)])
        case .parameter(let id):
            object(["source": jsonString("parameter"), "parameter": .string(id)])
        case .measure(let value):
            object([
                "source": jsonString("measure"), "field": .string(value.field),
                "aggregation": value.aggregation.json, "computation": value.computation.json,
            ])
        }
    }
}

public enum AnalyticsLabel: Hashable, Sendable {
    case none
    case value
    case computation
    /// Text with `<Value>` and `<Computation>` tokens
    case custom(text: JSString)
}

extension AnalyticsLabel: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["none", "value", "computation", "custom"]) {
        case "none": self = .none
        case "value": self = .value
        case "computation": self = .computation
        default: self = .custom(text: try object.string("text"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .none: object(["mode": jsonString("none")])
        case .value: object(["mode": jsonString("value")])
        case .computation: object(["mode": jsonString("computation")])
        case .custom(let text): object(["mode": jsonString("custom"), "text": .string(text)])
        }
    }
}

/// Every item drawn against an axis names the continuous pill that owns that axis
public struct AxisPlacement: Hashable, Sendable {
    public var id: Id
    public var scope: AnalyticsScope
    public var axisPillId: Id

    public init(id: Id, scope: AnalyticsScope, axisPillId: Id) {
        self.id = id
        self.scope = scope
        self.axisPillId = axisPillId
    }

    init(object: inout ObjectDecoder) throws {
        id = try object.id("id")
        scope = try object.decode("scope")
        axisPillId = try object.id("axisPillId")
    }
}

public struct ReferenceLine: Hashable, Sendable {
    public var placement: AxisPlacement
    public var value: AnalyticsValue
    public var label: AnalyticsLabel
    /// Confidence interval around an average or median, like 0.95
    public var confidence: Double?

    public init(
        placement: AxisPlacement, value: AnalyticsValue, label: AnalyticsLabel,
        confidence: Double? = nil
    ) {
        self.placement = placement
        self.value = value
        self.label = label
        self.confidence = confidence
    }
}

public struct ReferenceBand: Hashable, Sendable {
    public var placement: AxisPlacement
    public var from: AnalyticsValue
    public var to: AnalyticsValue
    public var label: AnalyticsLabel

    public init(
        placement: AxisPlacement, from: AnalyticsValue, to: AnalyticsValue, label: AnalyticsLabel
    ) {
        self.placement = placement
        self.from = from
        self.to = to
        self.label = label
    }
}

public enum Distribution: Hashable, Sendable {
    case percentages(values: [Double], of: AnalyticsValue)
    case percentiles(values: [Double])
    case quantiles(tiles: Int)
    case stdDev(factors: [Double], sample: Bool)
}

extension Distribution: SpecCodable {
    private static func numbers(_ object: inout ObjectDecoder, _ key: String, rule: NumberRule)
        throws -> [Double]
    {
        guard let raw = object.raw(key) else {
            throw object.failure(key, "Invalid input: expected the key, but it is missing")
        }
        let path = object.path.appending(key)
        return try readArray(raw, path: path, minimum: 1).enumerated().map {
            try readDouble($1, path: path.appending($0), rule: rule)
        }
    }

    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator(
            "type", among: ["percentages", "percentiles", "quantiles", "stdDev"])
        {
        case "percentages":
            self = .percentages(
                values: try Self.numbers(&object, "values", rule: .any), of: try object.decode("of")
            )
        case "percentiles":
            self = .percentiles(
                values: try Self.numbers(
                    &object, "values", rule: NumberRule(minimum: 0, maximum: 100)))
        case "quantiles":
            self = .quantiles(tiles: try object.int("tiles", rule: .int(minimum: 3, maximum: 10)))
        default:
            self = .stdDev(
                factors: try Self.numbers(&object, "factors", rule: .any),
                sample: try object.bool("sample"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .percentages(let values, let of):
            object([
                "type": jsonString("percentages"), "values": .array(values.map { .number($0) }),
                "of": of.json,
            ])
        case .percentiles(let values):
            object([
                "type": jsonString("percentiles"), "values": .array(values.map { .number($0) }),
            ])
        case .quantiles(let tiles):
            object(["type": jsonString("quantiles"), "tiles": jsonNumber(tiles)])
        case .stdDev(let factors, let sample):
            object([
                "type": jsonString("stdDev"), "factors": .array(factors.map { .number($0) }),
                "sample": .bool(sample),
            ])
        }
    }
}

public struct DistributionBand: Hashable, Sendable {
    public var placement: AxisPlacement
    public var distribution: Distribution
    public var symmetric: Bool
    public var label: AnalyticsLabel

    public init(
        placement: AxisPlacement, distribution: Distribution, symmetric: Bool, label: AnalyticsLabel
    ) {
        self.placement = placement
        self.distribution = distribution
        self.symmetric = symmetric
        self.label = label
    }
}

public enum Whiskers: String, StringEnum {
    case iqr, extent
}

public struct BoxPlot: Hashable, Sendable {
    public var placement: AxisPlacement
    public var whiskers: Whiskers
    public var hideUnderlyingMarks: Bool

    public init(placement: AxisPlacement, whiskers: Whiskers, hideUnderlyingMarks: Bool) {
        self.placement = placement
        self.whiskers = whiskers
        self.hideUnderlyingMarks = hideUnderlyingMarks
    }
}

public enum TrendModel: Hashable, Sendable {
    case linear
    case logarithmic
    case exponential
    case power
    case polynomial(degree: Int)
}

extension TrendModel: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator(
            "type", among: ["linear", "logarithmic", "exponential", "power", "polynomial"])
        {
        case "linear": self = .linear
        case "logarithmic": self = .logarithmic
        case "exponential": self = .exponential
        case "power": self = .power
        default:
            self = .polynomial(degree: try object.int("degree", rule: .int(minimum: 2, maximum: 8)))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .linear: object(["type": jsonString("linear")])
        case .logarithmic: object(["type": jsonString("logarithmic")])
        case .exponential: object(["type": jsonString("exponential")])
        case .power: object(["type": jsonString("power")])
        case .polynomial(let degree):
            object(["type": jsonString("polynomial"), "degree": jsonNumber(degree)])
        }
    }
}

public struct TrendLine: Hashable, Sendable {
    public var id: Id
    public var model: TrendModel
    public var perColor: Bool
    public var confidenceBands: Bool
    public var forceZeroIntercept: Bool

    public init(
        id: Id, model: TrendModel, perColor: Bool, confidenceBands: Bool, forceZeroIntercept: Bool
    ) {
        self.id = id
        self.model = model
        self.perColor = perColor
        self.confidenceBands = confidenceBands
        self.forceZeroIntercept = forceZeroIntercept
    }
}

public enum ForecastLength: Hashable, Sendable {
    case auto
    case exact(periods: Int)
    case until(date: JSString)
}

extension ForecastLength: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["auto", "exact", "until"]) {
        case "auto": self = .auto
        case "exact": self = .exact(periods: try object.int("periods", rule: .positiveInteger))
        default: self = .until(date: try object.string("date"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .auto: object(["mode": jsonString("auto")])
        case .exact(let periods):
            object(["mode": jsonString("exact"), "periods": jsonNumber(periods)])
        case .until(let date): object(["mode": jsonString("until"), "date": .string(date)])
        }
    }
}

public enum ForecastComponent: String, StringEnum {
    case none, additive, multiplicative
}

public enum ForecastModel: Hashable, Sendable {
    case auto
    case autoNoSeason
    case custom(trend: ForecastComponent, season: ForecastComponent)
}

extension ForecastModel: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["auto", "autoNoSeason", "custom"]) {
        case "auto": self = .auto
        case "autoNoSeason": self = .autoNoSeason
        default:
            self = .custom(trend: try object.decode("trend"), season: try object.decode("season"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .auto: object(["mode": jsonString("auto")])
        case .autoNoSeason: object(["mode": jsonString("autoNoSeason")])
        case .custom(let trend, let season):
            object(["mode": jsonString("custom"), "trend": trend.json, "season": season.json])
        }
    }
}

/// The prediction interval of a forecast. A required key that is `null` for "no interval".
public enum PredictionInterval: Hashable, Sendable {
    case none
    case p90
    case p95
    case p99
}

extension PredictionInterval: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        switch json {
        case .null: self = .none
        case .number(0.9): self = .p90
        case .number(0.95): self = .p95
        case .number(0.99): self = .p99
        default:
            throw SpecDecodingError(
                path: path, message: "Invalid input: expected one of 0.9 | 0.95 | 0.99 | null")
        }
    }

    public var json: JSONValue {
        switch self {
        case .none: .null
        case .p90: .number(0.9)
        case .p95: .number(0.95)
        case .p99: .number(0.99)
        }
    }
}

public struct Forecast: Hashable, Sendable {
    public var id: Id
    public var length: ForecastLength
    public var model: ForecastModel
    public var ignoreLast: Int
    public var fillMissingWithZero: Bool
    public var predictionInterval: PredictionInterval

    public init(
        id: Id, length: ForecastLength, model: ForecastModel, ignoreLast: Int,
        fillMissingWithZero: Bool, predictionInterval: PredictionInterval
    ) {
        self.id = id
        self.length = length
        self.model = model
        self.ignoreLast = ignoreLast
        self.fillMissingWithZero = fillMissingWithZero
        self.predictionInterval = predictionInterval
    }
}

public enum ClusterCount: Hashable, Sendable {
    case auto
    case count(Int)
}

extension ClusterCount: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        if case .string(let text) = json {
            guard text.units.elementsEqual("auto".utf16) else {
                throw SpecDecodingError(path: path, message: "Invalid input")
            }
            self = .auto
        } else {
            self = .count(try readInt(json, path: path, rule: .int(minimum: 2)))
        }
    }

    public var json: JSONValue {
        switch self {
        case .auto: jsonString("auto")
        case .count(let count): jsonNumber(count)
        }
    }
}

/// The result is a generated Clusters dimension on Color
public struct Cluster: Hashable, Sendable {
    public var id: Id
    public var clusters: ClusterCount
    public var variables: [Id]

    public init(id: Id, clusters: ClusterCount, variables: [Id]) {
        self.id = id
        self.clusters = clusters
        self.variables = variables
    }
}

public enum AnalyticsItem: Hashable, Sendable {
    case referenceLine(ReferenceLine)
    case referenceBand(ReferenceBand)
    case distributionBand(DistributionBand)
    case boxPlot(BoxPlot)
    case trendLine(TrendLine)
    case forecast(Forecast)
    case cluster(Cluster)

    public var id: Id {
        switch self {
        case .referenceLine(let item): item.placement.id
        case .referenceBand(let item): item.placement.id
        case .distributionBand(let item): item.placement.id
        case .boxPlot(let item): item.placement.id
        case .trendLine(let item): item.id
        case .forecast(let item): item.id
        case .cluster(let item): item.id
        }
    }
}

extension AnalyticsItem: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let kind = try object.discriminator(
            "kind",
            among: [
                "referenceLine", "referenceBand", "distributionBand", "boxPlot", "trendLine",
                "forecast", "cluster",
            ])
        switch kind {
        case "referenceLine":
            self = .referenceLine(
                ReferenceLine(
                    placement: try AxisPlacement(object: &object),
                    value: try object.decode("value"),
                    label: try object.decode("label"),
                    confidence: try object.doubleIfPresent(
                        "confidence", rule: NumberRule(exclusiveMinimum: 0, exclusiveMaximum: 1))))
        case "referenceBand":
            self = .referenceBand(
                ReferenceBand(
                    placement: try AxisPlacement(object: &object), from: try object.decode("from"),
                    to: try object.decode("to"), label: try object.decode("label")))
        case "distributionBand":
            self = .distributionBand(
                DistributionBand(
                    placement: try AxisPlacement(object: &object),
                    distribution: try object.decode("distribution"),
                    symmetric: try object.bool("symmetric"), label: try object.decode("label")))
        case "boxPlot":
            self = .boxPlot(
                BoxPlot(
                    placement: try AxisPlacement(object: &object),
                    whiskers: try object.decode("whiskers"),
                    hideUnderlyingMarks: try object.bool("hideUnderlyingMarks")))
        case "trendLine":
            self = .trendLine(
                TrendLine(
                    id: try object.id("id"), model: try object.decode("model"),
                    perColor: try object.bool("perColor"),
                    confidenceBands: try object.bool("confidenceBands"),
                    forceZeroIntercept: try object.bool("forceZeroIntercept")))
        case "forecast":
            self = .forecast(
                Forecast(
                    id: try object.id("id"), length: try object.decode("length"),
                    model: try object.decode("model"),
                    ignoreLast: try object.int("ignoreLast", rule: .nonNegativeInteger),
                    fillMissingWithZero: try object.bool("fillMissingWithZero"),
                    predictionInterval: try object.decode("predictionInterval")))
        default:
            self = .cluster(
                Cluster(
                    id: try object.id("id"), clusters: try object.decode("clusters"),
                    variables: try object.ids("variables", minimum: 1)))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .referenceLine(let item):
            object([
                "kind": jsonString("referenceLine"), "id": .string(item.placement.id),
                "scope": item.placement.scope.json,
                "axisPillId": .string(item.placement.axisPillId),
                "value": item.value.json, "label": item.label.json,
                "confidence": item.confidence.map { .number($0) },
            ])
        case .referenceBand(let item):
            object([
                "kind": jsonString("referenceBand"), "id": .string(item.placement.id),
                "scope": item.placement.scope.json,
                "axisPillId": .string(item.placement.axisPillId),
                "from": item.from.json, "to": item.to.json, "label": item.label.json,
            ])
        case .distributionBand(let item):
            object([
                "kind": jsonString("distributionBand"), "id": .string(item.placement.id),
                "scope": item.placement.scope.json,
                "axisPillId": .string(item.placement.axisPillId),
                "distribution": item.distribution.json, "symmetric": .bool(item.symmetric),
                "label": item.label.json,
            ])
        case .boxPlot(let item):
            object([
                "kind": jsonString("boxPlot"), "id": .string(item.placement.id),
                "scope": item.placement.scope.json,
                "axisPillId": .string(item.placement.axisPillId),
                "whiskers": item.whiskers.json,
                "hideUnderlyingMarks": .bool(item.hideUnderlyingMarks),
            ])
        case .trendLine(let item):
            object([
                "kind": jsonString("trendLine"), "id": .string(item.id), "model": item.model.json,
                "perColor": .bool(item.perColor), "confidenceBands": .bool(item.confidenceBands),
                "forceZeroIntercept": .bool(item.forceZeroIntercept),
            ])
        case .forecast(let item):
            object([
                "kind": jsonString("forecast"), "id": .string(item.id), "length": item.length.json,
                "model": item.model.json, "ignoreLast": jsonNumber(item.ignoreLast),
                "fillMissingWithZero": .bool(item.fillMissingWithZero),
                "predictionInterval": item.predictionInterval.json,
            ])
        case .cluster(let item):
            object([
                "kind": jsonString("cluster"), "id": .string(item.id),
                "clusters": item.clusters.json,
                "variables": .array(item.variables.map { .string($0) }),
            ])
        }
    }
}
