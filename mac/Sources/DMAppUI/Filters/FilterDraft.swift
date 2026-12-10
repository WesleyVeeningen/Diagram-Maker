import DMCompiler
import DMCore
import DMSession
import DMSpec

/// How a measure is filtered: on each row ("All values", like Tableau's) or on an aggregate
public enum MeasureChoice: Hashable, Sendable {
    case allValues
    case aggregate(Aggregation)

    /// The order the dialog lists them in, like Tableau's "How do you want to filter on Sales?"
    public static let all: [MeasureChoice] =
        [.allValues]
        + [.sum, .avg, .median, .count, .countd, .min, .max, .stdev, .stdevp, .var, .varp].map {
            .aggregate($0)
        }

    public var label: String {
        switch self {
        case .allValues: "All values"
        case .aggregate(let aggregation): aggregationLabel(aggregation).name
        }
    }
}

/// What the filter dialog is editing (port of the state in src/ui/filters/FilterDialog.tsx). Each
/// tab keeps its own draft, so looking at another tab loses nothing. OK writes the tab on screen.
///
/// A measure that was just dropped on Filters starts on a step of its own that asks for the
/// aggregation, or "All values" for a row-level filter; the tabs come after it.
public struct FilterDraft: Hashable, Sendable {
    public enum Step: Hashable, Sendable {
        /// "How do you want to filter on Sales?"
        case measure
        case condition
    }

    public let original: Filter
    public let dataSource: DataSource
    public var step: Step
    public var tab: DialogTab
    public private(set) var drafts: [DialogTab: FilterCondition]
    public var measure: MeasureChoice?
    public var inContext: Bool

    /// `fresh`: the filter was just dropped, so a measure asks how to filter first
    public init(_ filter: Filter, dataSource: DataSource, fresh: Bool = false) {
        original = filter
        self.dataSource = dataSource
        let field = findField(dataSource, filter.field)
        let isMeasure = field?.role == .measure || filter.aggregation != nil
        if isMeasure {
            measure = filter.aggregation.map(MeasureChoice.aggregate) ?? .allValues
        }
        step = fresh && isMeasure ? .measure : .condition
        tab = tabOf(filter.condition)
        // Selected marks from an action have no tab of their own: the list starts fresh
        if case .tuples = filter.condition {
            drafts = [:]
        } else {
            drafts = [tabOf(filter.condition): filter.condition]
        }
        inContext = filter.stage == .context
        if !tabs.contains(tab) { tab = tabs[0] }
    }

    public var field: Field? { findField(dataSource, original.field) }

    /// The filter as it would be written, before the condition
    public var shape: Filter {
        var filter = original
        switch measure {
        case .aggregate(let aggregation)?:
            filter.aggregation = aggregation
            filter.stage = .measure
        case .allValues?:
            filter.aggregation = nil
            if filter.stage == .measure { filter.stage = .dimension }
        case nil:
            break
        }
        if canContext { filter.stage = inContext ? .context : .dimension }
        return filter
    }

    /// The tabs for this filter. A condition the dialog has no tab for keeps its own.
    public var tabs: [DialogTab] {
        var probe = original
        if let measure {
            probe.aggregation = nil
            if case .aggregate(let aggregation) = measure { probe.aggregation = aggregation }
            probe.condition = .range(RangeCondition(includeNull: false))
        }
        let list = tabsFor(filterMode(probe, field), field)
        let own = tabOf(original.condition)
        return list.contains(own) || measure != nil ? list : list + [own]
    }

    /// "Add to Context" is for filters on members, not on aggregates or table calcs
    public var canContext: Bool {
        if case .aggregate? = measure { return false }
        let stage =
            measure == .allValues && original.stage == .measure ? .dimension : original.stage
        return stage == .dimension || stage == .context
    }

    /// The condition on the tab on screen
    public var condition: FilterCondition {
        get { drafts[tab] ?? defaultCondition(tab, dataSource) }
        set { drafts[tab] = newValue }
    }

    /// A draft OK can write. Condition and Top need a field to rank by, a formula some text.
    public var isComplete: Bool {
        guard step == .condition else { return false }
        switch condition {
        case .compare(let compare): return !compare.by.isEmpty
        case .topN(let top): return !top.by.isEmpty
        case .formula(let formula): return !formula.formula.isBlank
        default: return true
        }
    }

    /// The measure step's Next: to the tabs, on Range. A different aggregation has other bounds,
    /// so a range drafted for the old one starts over.
    public mutating func chooseMeasure(_ choice: MeasureChoice) {
        if measure != choice { drafts[.range] = nil }
        measure = choice
    }

    public mutating func next() {
        step = .condition
        if !tabs.contains(tab) { tab = tabs[0] }
    }

    /// The filter OK writes, or `nil` when the draft isn't complete
    public var result: Filter? {
        guard isComplete else { return nil }
        var filter = shape
        filter.condition = condition
        return filter
    }

    /// The domain this tab's control needs
    public var need: DomainNeed? { needOf(condition) }
}

/// The values a condition's control needs: the members (a checkbox list) or the bounds (a slider)
public func needOf(_ condition: FilterCondition) -> DomainNeed? {
    switch condition {
    case .list: .members
    case .range: .range
    default: nil
    }
}
