import DMCore
import DMSpec

// Show Me: from the fields in play to a ranked list of chart types, each with the change that
// builds it (port of src/showme/suggest.ts). Pure: nothing changes until the caller applies one.

public struct Suggestion: Hashable, Sendable {
    public let chart: ChartId
    public let label: String
    public let enabled: Bool
    /// Higher is better. The best pick gets `bestBonus` on top of its preference.
    public internal(set) var score: Int
    /// What the chart needs, like "needs 1 date, 0+ dimensions, 1+ measures". When the chart is
    /// disabled for another reason that reason is added after a semicolon.
    public let reason: String

    /// How the selection splits for this chart, and the data source's fields
    let picked: Picked

    /// The best pick for these fields
    public var isBest: Bool { score >= bestBonus }

    /// Rebuild the sheet as this chart. Throws when the chart is disabled.
    public func apply(_ sheet: Sheet) throws -> Sheet {
        guard enabled else { throw SpecError("\(label) is not available: \(reason)") }
        var draft = try Draft(sheet, fields: picked.fields)
        try draft.clearView()
        try DMShowMe.chart(chart).build(&draft, picked)
        return draft.sheet
    }
}

public let bestBonus = 100

/// How many fields of each kind, for the "best pick" rules. `dimensions` are the plain ones:
/// dates and places have their own rules above them.
private struct Counts {
    let dimensions: Int
    let dates: Int
    let geos: Int
    let measures: Int
}

/// The "best pick" rules (docs/recon/vizql.md §6): the first match whose chart is enabled wins
private let bestRules: [(when: @Sendable (Counts) -> Bool, chart: ChartId)] = [
    ({ $0.geos >= 1 }, .symbolMap),
    ({ $0.dates >= 1 && $0.measures >= 1 }, .continuousLines),
    ({ $0.dimensions == 0 && $0.measures >= 2 && $0.measures <= 4 }, .scatterPlot),
    ({ $0.dimensions >= 2 && $0.measures >= 1 }, .textTable),
    ({ $0.dimensions <= 1 && $0.measures >= 1 }, .horizontalBars),
    ({ $0.dimensions >= 1 && $0.measures == 0 }, .textTable),
]

/// Ranked: enabled charts by score (best first), then the disabled ones in panel order.
/// `selected` are the fields picked in the data pane; the fields already in the view count too.
/// `fields` are the fields of the sheet's data source.
public func suggest(_ selected: [FieldId], _ sheet: Sheet, _ fields: [Field]) -> [Suggestion] {
    let selection = classify(collectFields(selected, sheet, fields))
    var suggestions = charts.map { evaluate($0, selection, fields) }

    if let best = bestChart(selection, suggestions) {
        for index in suggestions.indices where suggestions[index].chart == best {
            suggestions[index].score += bestBonus
        }
    }

    // A stable sort, like Array.prototype.sort: equal scores keep the panel order
    let enabled = suggestions.enumerated()
        .filter { $0.element.enabled }
        .sorted { ($1.element.score, $0.offset) < ($0.element.score, $1.offset) }
        .map(\.element)
    return enabled + suggestions.filter { !$0.enabled }
}

private func evaluate(_ chart: ChartDefinition, _ selection: Selection, _ fields: [Field])
    -> Suggestion
{
    let picked = pick(chart.requires, selection, fields)
    let requires = chart.requires

    let countsFit =
        selection.dates.count >= (requires.dates?.min ?? 0)
        && selection.geos.count >= (requires.geo?.min ?? 0)
        && requires.dimensions.contains(picked.dimensions.count)
        && requires.measures.contains(picked.measures.count)
    let missing = countsFit ? chart.needs(picked) : nil
    let enabled = countsFit && missing == nil

    var reason = describe(chart)
    if let missing { reason += "; \(missing)" }

    return Suggestion(
        chart: chart.id, label: chart.label, enabled: enabled,
        score: enabled ? chart.preference : 0, reason: reason, picked: picked)
}

private func bestChart(_ selection: Selection, _ suggestions: [Suggestion]) -> ChartId? {
    let counts = Counts(
        dimensions: selection.dimensions.count - selection.dates.count - selection.geos.count,
        dates: selection.dates.count, geos: selection.geos.count,
        measures: selection.measures.count)
    func isEnabled(_ id: ChartId) -> Bool {
        suggestions.contains { $0.chart == id && $0.enabled }
    }
    return bestRules.first { $0.when(counts) && isEnabled($0.chart) }?.chart
}

/// The hover text: "needs 1 date, 0+ dimensions, 1+ measures"
public func describe(_ chart: ChartDefinition) -> String {
    let requires = chart.requires
    var parts: [String] = []
    if let dates = requires.dates { parts.append(countText(dates, "date", "dates")) }
    if let geo = requires.geo {
        parts.append(countText(geo, "geographic field", "geographic fields"))
    }
    parts.append(countText(requires.dimensions, "dimension", "dimensions"))
    parts.append(countText(requires.measures, "measure", "measures"))
    return "needs \(parts.joined(separator: ", "))"
}

private func countText(_ range: CountRange, _ one: String, _ many: String) -> String {
    guard let max = range.max else { return "\(range.min)+ \(many)" }
    if range.min == max { return "\(range.min) \(range.min == 1 ? one : many)" }
    return "\(range.min)–\(max) \(many)"
}
