import DMCore
import DMSpec

// The Show Me chart types: what each one needs and how it lays out the view (port of
// src/showme/charts.ts, docs/recon/vizql.md §6). The order of `charts` is the order of the panel.

public enum ChartId: String, Hashable, Sendable, CaseIterable {
    case textTable, heatMap, highlightTable, symbolMap, filledMap, pie, horizontalBars
    case stackedBars, sideBySideBars, treemap, circleView, sideBySideCircles, continuousLines
    case discreteLines, dualLines, continuousArea, discreteArea, dualCombination, scatterPlot
    case histogram, boxAndWhisker, gantt, bulletGraph, packedBubbles
}

/// How many fields of one kind a chart takes. `max` is `nil` for "or more".
public struct CountRange: Hashable, Sendable {
    public let min: Int
    public let max: Int?

    public init(_ min: Int, _ max: Int?) {
        self.min = min
        self.max = max
    }

    func contains(_ count: Int) -> Bool {
        count >= min && count <= (max ?? Int.max)
    }

    static let any = CountRange(0, nil)
    static let oneOrMore = CountRange(1, nil)
    static func exactly(_ count: Int) -> CountRange { CountRange(count, count) }
}

public struct Requirements: Hashable, Sendable {
    /// Date dimensions. Up to `max` of them are used as the date; any others count as ordinary
    /// dimensions.
    public var dates: CountRange?
    /// Geographic dimensions, used the same way
    public var geo: CountRange?
    /// The other dimensions
    public var dimensions: CountRange
    public var measures: CountRange
}

/// The selected fields split up the way one chart uses them
public struct Picked: Hashable, Sendable {
    public var dates: [Field]
    public var geos: [Field]
    /// Dimensions not used as the date or the place
    public var dimensions: [Field]
    public var measures: [Field]
    /// Every field of the data source
    public var fields: [Field]
}

public struct ChartDefinition: Sendable {
    public let id: ChartId
    public let label: String
    public let requires: Requirements
    /// How good a default the chart is when no "best pick" rule names one. Higher is better.
    public let preference: Int
    /// A need the field counts can't express (latitude/longitude, a bin field): what is missing,
    /// or `nil` when the chart can be built
    let needs: @Sendable (Picked) -> String?
    /// Lay out the cleared view
    let build: @Sendable (inout Draft, Picked) throws -> Void

    init(
        _ id: ChartId, _ label: String, requires: Requirements, preference: Int,
        needs: @escaping @Sendable (Picked) -> String? = { _ in nil },
        build: @escaping @Sendable (inout Draft, Picked) throws -> Void
    ) {
        self.id = id
        self.label = label
        self.requires = requires
        self.preference = preference
        self.needs = needs
        self.build = build
    }
}

/// Split the selection for one chart's requirements
func pick(_ requires: Requirements, _ selection: Selection, _ fields: [Field]) -> Picked {
    let dates = Array(selection.dates.prefix(requires.dates?.max ?? 0))
    let geos = Array(selection.geos.prefix(requires.geo?.max ?? 0))
    let used = dates + geos
    return Picked(
        dates: dates, geos: geos,
        dimensions: selection.dimensions.filter { !used.contains($0) },
        measures: selection.measures, fields: fields)
}

private func latitudeOf(_ fields: [Field]) -> Field? {
    fields.first { $0.base.geoRole == .latitude }
}

private func longitudeOf(_ fields: [Field]) -> Field? {
    fields.first { $0.base.geoRole == .longitude }
}

private func needsLatLong(_ picked: Picked) -> String? {
    if latitudeOf(picked.fields) != nil && longitudeOf(picked.fields) != nil { return nil }
    return "needs latitude and longitude fields in the data source"
}

/// The bin field made from the one selected measure
private func binOf(_ picked: Picked) -> Field? {
    let measure = picked.measures.first
    return picked.fields.first { $0.source == "bin" && $0.of != nil && $0.of == measure?.id }
}

extension Draft {
    /// Longitude on Columns and latitude on Rows
    fileprivate mutating func putLatLong() throws {
        if let longitude = longitudeOf(fields) { try put(longitude.id, .shelf(.columns)) }
        if let latitude = latitudeOf(fields) { try put(latitude.id, .shelf(.rows)) }
    }

    /// The date as a continuous axis on Columns
    @discardableResult
    fileprivate mutating func putContinuousDate(_ date: Field, level: DateTrunc = .month) throws
        -> Id
    {
        try put(date.id, .shelf(.columns), NewPill(date: .trunc(level)))
    }

    /// The date as YEAR and QUARTER headers on Columns
    fileprivate mutating func putDiscreteDate(_ date: Field) throws {
        let year = try put(date.id, .shelf(.columns), NewPill(date: .part(.year)))
        try drill(year)
    }

    fileprivate mutating func buildLines(_ picked: Picked, continuous: Bool) throws {
        if continuous {
            try putContinuousDate(picked.dates[0])
        } else {
            try putDiscreteDate(picked.dates[0])
        }
        try putAll(picked.measures, .shelf(.rows))
        try putColorAndDetail(picked.dimensions)
    }

    /// Two measures on Rows sharing one pane
    fileprivate mutating func buildDual(_ picked: Picked) throws -> Id {
        try putContinuousDate(picked.dates[0])
        try put(picked.measures[0].id, .shelf(.rows))
        let secondPill = try put(picked.measures[1].id, .shelf(.rows))
        try dualAxis(secondPill)
        try putColorAndDetail(picked.dimensions)
        return secondPill
    }
}

private let color = ShelfTarget.marks(encoding: .single(.color))
private let size = ShelfTarget.marks(encoding: .single(.size))
private let angle = ShelfTarget.marks(encoding: .single(.angle))
private let label = ShelfTarget.marks(encoding: .list(.label))
private let detail = ShelfTarget.marks(encoding: .list(.detail))

public let charts: [ChartDefinition] = [
    // Dimensions as headers, measures as numbers. Without a measure the cells show "Abc".
    ChartDefinition(
        .textTable, "Text table",
        requires: Requirements(dimensions: .oneOrMore, measures: .any), preference: 40
    ) { draft, picked in
        try draft.putCrosstab(picked.dimensions)
        if picked.measures.count == 1 {
            try draft.put(picked.measures[0].id, label)
        } else if picked.measures.count > 1 {
            try draft.putMeasureValues(picked.measures, names: .shelf(.columns), values: label)
        }
        try draft.mark(.text)
    },
    ChartDefinition(
        .heatMap, "Heat map",
        requires: Requirements(dimensions: .oneOrMore, measures: CountRange(1, 2)),
        preference: 25
    ) { draft, picked in
        try draft.putCrosstab(picked.dimensions)
        try draft.put(picked.measures[0].id, color)
        if picked.measures.count > 1 { try draft.put(picked.measures[1].id, size) }
        try draft.mark(.square)
    },
    ChartDefinition(
        .highlightTable, "Highlight table",
        requires: Requirements(dimensions: .oneOrMore, measures: .exactly(1)), preference: 28
    ) { draft, picked in
        try draft.putCrosstab(picked.dimensions)
        try draft.put(picked.measures[0].id, color)
        try draft.put(picked.measures[0].id, label)
        try draft.mark(.square)
    },
    ChartDefinition(
        .symbolMap, "Symbol map",
        requires: Requirements(
            geo: .oneOrMore, dimensions: .any, measures: CountRange(0, 2)),
        preference: 40, needs: needsLatLong
    ) { draft, picked in
        try draft.putLatLong()
        try draft.putAll(picked.geos + picked.dimensions, detail)
        if picked.measures.count > 0 { try draft.put(picked.measures[0].id, size) }
        if picked.measures.count > 1 { try draft.put(picked.measures[1].id, color) }
        try draft.mark(.circle)
    },
    ChartDefinition(
        .filledMap, "Filled map",
        requires: Requirements(
            geo: .exactly(1), dimensions: .any, measures: CountRange(0, 1)),
        preference: 30, needs: needsLatLong
    ) { draft, picked in
        try draft.putLatLong()
        try draft.putAll(picked.geos + picked.dimensions, detail)
        if picked.measures.count > 0 { try draft.put(picked.measures[0].id, color) }
        try draft.mark(.map)
    },
    ChartDefinition(
        .pie, "Pie chart",
        requires: Requirements(dimensions: .oneOrMore, measures: CountRange(1, 2)),
        preference: 14
    ) { draft, picked in
        try draft.putColorAndDetail(picked.dimensions)
        try draft.put(picked.measures[0].id, angle)
        if picked.measures.count > 1 { try draft.put(picked.measures[1].id, size) }
        try draft.mark(.pie)
    },
    ChartDefinition(
        .horizontalBars, "Horizontal bars",
        requires: Requirements(dimensions: .any, measures: .oneOrMore), preference: 50
    ) { draft, picked in
        try draft.putAll(picked.dimensions, .shelf(.rows))
        try draft.putAll(picked.measures, .shelf(.columns))
        try draft.mark(.bar)
    },
    // The last dimension splits each bar by color
    ChartDefinition(
        .stackedBars, "Stacked bars",
        requires: Requirements(dimensions: .oneOrMore, measures: .oneOrMore), preference: 30
    ) { draft, picked in
        try draft.putAll(picked.dimensions.dropLast(), .shelf(.rows))
        try draft.putAll(picked.dimensions.suffix(1), color)
        try draft.putAll(picked.measures, .shelf(.columns))
        try draft.mark(.bar)
    },
    // Vertical bars, the last dimension (or the measure names) both on Columns and Color
    ChartDefinition(
        .sideBySideBars, "Side-by-side bars",
        requires: Requirements(dimensions: .oneOrMore, measures: .oneOrMore), preference: 35
    ) { draft, picked in
        try draft.putAll(picked.dimensions, .shelf(.columns))
        if picked.measures.count == 1 {
            try draft.put(picked.measures[0].id, .shelf(.rows))
            try draft.put(picked.dimensions[picked.dimensions.count - 1].id, color)
        } else {
            try draft.putMeasureValues(
                picked.measures, names: .shelf(.columns), values: .shelf(.rows))
            try draft.put(GeneratedField.measureNames, color)
        }
        try draft.mark(.bar)
    },
    ChartDefinition(
        .treemap, "Treemap",
        requires: Requirements(dimensions: .oneOrMore, measures: CountRange(1, 2)),
        preference: 15
    ) { draft, picked in
        try draft.putAll(picked.dimensions, label)
        try draft.put(picked.measures[0].id, size)
        let colorBy = picked.measures.count > 1 ? picked.measures[1] : picked.measures[0]
        try draft.put(colorBy.id, color)
        try draft.mark(.square)
    },
    ChartDefinition(
        .circleView, "Circle view",
        requires: Requirements(dimensions: .oneOrMore, measures: .oneOrMore), preference: 18
    ) { draft, picked in
        try draft.putAll(picked.dimensions.prefix(1), .shelf(.rows))
        try draft.putColorAndDetail(Array(picked.dimensions.dropFirst()))
        try draft.putAll(picked.measures, .shelf(.columns))
        try draft.mark(.circle)
    },
    ChartDefinition(
        .sideBySideCircles, "Side-by-side circles",
        requires: Requirements(dimensions: .oneOrMore, measures: .oneOrMore), preference: 16
    ) { draft, picked in
        try draft.putAll(picked.dimensions, .shelf(.rows))
        try draft.put(picked.dimensions[picked.dimensions.count - 1].id, color)
        try draft.putAll(picked.measures, .shelf(.columns))
        try draft.mark(.circle)
    },
    // Monthly instead of yearly: a few yearly points barely make a line
    ChartDefinition(
        .continuousLines, "Lines (continuous)",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .oneOrMore),
        preference: 45
    ) { draft, picked in
        try draft.buildLines(picked, continuous: true)
        try draft.mark(.line)
    },
    ChartDefinition(
        .discreteLines, "Lines (discrete)",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .oneOrMore),
        preference: 30
    ) { draft, picked in
        try draft.buildLines(picked, continuous: false)
        try draft.mark(.line)
    },
    ChartDefinition(
        .dualLines, "Dual lines",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .exactly(2)),
        preference: 20
    ) { draft, picked in
        _ = try draft.buildDual(picked)
        try draft.mark(.line)
    },
    ChartDefinition(
        .continuousArea, "Area (continuous)",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .oneOrMore),
        preference: 22
    ) { draft, picked in
        try draft.buildLines(picked, continuous: true)
        try draft.mark(.area)
    },
    ChartDefinition(
        .discreteArea, "Area (discrete)",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .oneOrMore),
        preference: 20
    ) { draft, picked in
        try draft.buildLines(picked, continuous: false)
        try draft.mark(.area)
    },
    // Bars for the first measure, a line for the second, on a dual axis
    ChartDefinition(
        .dualCombination, "Dual combination",
        requires: Requirements(dates: .exactly(1), dimensions: .any, measures: .exactly(2)),
        preference: 20
    ) { draft, picked in
        let secondPill = try draft.buildDual(picked)
        try draft.mark(.bar)
        try draft.ownCard(secondPill, .line)
    },
    // Extra measures go on Color and Size, dimensions split the marks
    ChartDefinition(
        .scatterPlot, "Scatter plot",
        requires: Requirements(dimensions: .any, measures: CountRange(2, 4)), preference: 40
    ) { draft, picked in
        let measures = picked.measures
        try draft.put(measures[0].id, .shelf(.columns))
        try draft.put(measures[1].id, .shelf(.rows))
        try draft.putAll(picked.dimensions, detail)
        if measures.count > 2 { try draft.put(measures[2].id, color) }
        if measures.count > 3 { try draft.put(measures[3].id, size) }
        try draft.mark(.circle)
    },
    // Bins of the measure on Columns, the count per bin on Rows. Uses a bin field the data
    // source already has, because a sheet change can't add fields.
    ChartDefinition(
        .histogram, "Histogram",
        requires: Requirements(dimensions: .exactly(0), measures: .exactly(1)), preference: 25,
        needs: { picked in
            if picked.measures.count != 1 || binOf(picked) != nil { return nil }
            return "needs bins of \(picked.measures[0].name.string) (create bins first)"
        },
        build: { draft, picked in
            if let bin = binOf(picked) {
                try draft.put(bin.id, .shelf(.columns), NewPill(kind: .discrete))
            }
            try draft.put(picked.measures[0].id, .shelf(.rows), NewPill(aggregation: .count))
            try draft.mark(.bar)
        }),
    // One circle per member with a box plot drawn over them. With one dimension the members only
    // split the marks (one box); without one each row is a mark.
    ChartDefinition(
        .boxAndWhisker, "Box-and-whisker plot",
        requires: Requirements(dimensions: .any, measures: .oneOrMore), preference: 18
    ) { draft, picked in
        let dimensions = picked.dimensions
        if dimensions.count > 1 {
            try draft.putAll(dimensions.prefix(1), .shelf(.columns))
            try draft.putAll(dimensions.dropFirst(), detail)
        } else {
            try draft.putAll(dimensions, detail)
        }
        if dimensions.isEmpty { try draft.aggregateMeasures(false) }
        let pills = try draft.putAll(picked.measures, .shelf(.rows))
        for pillId in pills {
            try draft.analytics(
                .boxPlot(
                    BoxPlot(
                        placement: AxisPlacement(id: "", scope: .pane, axisPillId: pillId),
                        whiskers: .iqr, hideUnderlyingMarks: false)))
        }
        try draft.mark(.circle)
    },
    // A bar from each date, one row per member; the first measure sets the length
    ChartDefinition(
        .gantt, "Gantt chart",
        requires: Requirements(
            dates: .exactly(1), dimensions: .oneOrMore, measures: CountRange(0, 2)),
        preference: 15
    ) { draft, picked in
        try draft.putContinuousDate(picked.dates[0], level: .day)
        try draft.putAll(picked.dimensions, .shelf(.rows))
        if picked.measures.count > 0 { try draft.put(picked.measures[0].id, size) }
        if picked.measures.count > 1 { try draft.put(picked.measures[1].id, color) }
        try draft.mark(.gantt)
    },
    // A bar for the first measure, the second as a target line in each cell with bands at 60%
    // and 80% of it
    ChartDefinition(
        .bulletGraph, "Bullet graph",
        requires: Requirements(dimensions: .any, measures: .exactly(2)), preference: 18
    ) { draft, picked in
        let actual = picked.measures[0]
        let target = picked.measures[1]
        try draft.putAll(picked.dimensions, .shelf(.rows))
        let axis = try draft.put(actual.id, .shelf(.columns))
        try draft.put(target.id, detail)
        let targetValue = AnalyticsValue.measure(
            MeasureValue(
                field: target.id, aggregation: target.defaultAggregation, computation: .avg))
        let placement = AxisPlacement(id: "", scope: .cell, axisPillId: axis)
        try draft.analytics(
            .distributionBand(
                DistributionBand(
                    placement: placement,
                    distribution: .percentages(values: [60, 80], of: targetValue),
                    symmetric: false, label: .none)))
        try draft.analytics(
            .referenceLine(ReferenceLine(placement: placement, value: targetValue, label: .none)))
        try draft.mark(.bar)
    },
    ChartDefinition(
        .packedBubbles, "Packed bubbles",
        requires: Requirements(dimensions: .oneOrMore, measures: CountRange(1, 2)),
        preference: 12
    ) { draft, picked in
        try draft.putAll(picked.dimensions, label)
        try draft.put(picked.measures[0].id, size)
        let colorBy = picked.measures.count > 1 ? picked.measures[1] : picked.dimensions[0]
        try draft.put(colorBy.id, color)
        try draft.mark(.circle)
    },
]

/// The definition of one chart
public func chart(_ id: ChartId) -> ChartDefinition {
    // Every id has a definition: the list is the whole enum, checked by a test
    charts.first { $0.id == id }!
}
