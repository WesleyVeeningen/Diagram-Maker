import DMSpec

/// How an aggregation is named on screen (port of `aggregationLabels` in src/ui/labels.ts)
public struct AggregationLabel: Hashable, Sendable {
    /// In a pill: SUM(Sales)
    public let short: String
    /// In a menu: Sum
    public let name: String
}

public func aggregationLabel(_ aggregation: Aggregation) -> AggregationLabel {
    switch aggregation {
    case .sum: AggregationLabel(short: "SUM", name: "Sum")
    case .avg: AggregationLabel(short: "AVG", name: "Average")
    case .median: AggregationLabel(short: "MEDIAN", name: "Median")
    case .count: AggregationLabel(short: "CNT", name: "Count")
    case .countd: AggregationLabel(short: "CNTD", name: "Count (distinct)")
    case .min: AggregationLabel(short: "MIN", name: "Minimum")
    case .max: AggregationLabel(short: "MAX", name: "Maximum")
    case .attr: AggregationLabel(short: "ATTR", name: "Attribute")
    case .stdev: AggregationLabel(short: "STDEV", name: "Std. deviation")
    case .stdevp: AggregationLabel(short: "STDEVP", name: "Std. deviation (pop.)")
    case .var: AggregationLabel(short: "VAR", name: "Variance")
    case .varp: AggregationLabel(short: "VARP", name: "Variance (pop.)")
    case .agg: AggregationLabel(short: "AGG", name: "Aggregate")
    }
}
