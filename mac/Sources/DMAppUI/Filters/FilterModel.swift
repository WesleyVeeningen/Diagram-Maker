import DMCore
import DMSession
import DMSpec
import Foundation

// What the filter dialog and the quick filter cards show for a filter, and how a choice on screen
// becomes a filter condition (port of src/ui/filters/model.ts). Pure, no SwiftUI, so every rule
// has a unit test.

/// How a filter is picked:
/// - `values`: a dimension picked by member (list, wildcard, condition, Top N)
/// - `dates`: a date as a moment in time (relative dates, a range of dates)
/// - `measure`: an aggregate, or a number on "All values" (a range of values)
public enum FilterMode: Hashable, Sendable {
    case values, dates, measure
}

public func filterMode(_ filter: Filter, _ field: Field?) -> FilterMode {
    if filter.stage == .measure || filter.aggregation != nil { return .measure }
    if let field, isDateType(field.dataType) {
        if case .part = filter.date {} else { return .dates }
    }
    if field?.role == .measure, case .range = filter.condition { return .measure }
    return .values
}

/// The dialog's tabs, like Tableau's
public enum DialogTab: String, CaseIterable, Hashable, Sendable {
    case list, wildcard, condition, top, relative, range, special

    public var label: String {
        switch self {
        case .list: "General"
        case .wildcard: "Wildcard"
        case .condition: "Condition"
        case .top: "Top"
        case .relative: "Relative Dates"
        case .range: "Range"
        case .special: "Special"
        }
    }
}

public func tabsFor(_ mode: FilterMode, _ field: Field?) -> [DialogTab] {
    switch mode {
    // Individual dates are a list, like Tableau's "Individual dates"
    case .dates: return [.list, .relative, .range, .special]
    case .measure: return [.range, .special]
    case .values:
        var tabs: [DialogTab] = [.list]
        if field?.dataType == .string { tabs.append(.wildcard) }
        return tabs + [.condition, .top]
    }
}

/// The tab a condition is edited on
public func tabOf(_ condition: FilterCondition) -> DialogTab {
    switch condition {
    case .list, .tuples: .list
    case .wildcard: .wildcard
    case .compare, .formula: .condition
    case .topN: .top
    case .relativeDate: .relative
    case .range: .range
    case .special: .special
    }
}

/// The measure a condition or Top N ranks by when the user hasn't picked one: the first visible
/// measure of the data source
func firstMeasure(_ dataSource: DataSource) -> Field? {
    dataSource.fields.first { $0.role == .measure && $0.base.hidden != true }
}

/// What a tab starts with when the filter has nothing for it yet
public func defaultCondition(_ tab: DialogTab, _ dataSource: DataSource) -> FilterCondition {
    let measure = firstMeasure(dataSource)
    let by = measure?.id ?? ""
    let aggregation = measure?.defaultAggregation ?? .sum
    switch tab {
    case .list: return .list(keepAll())
    case .wildcard:
        return .wildcard(WildcardCondition(mode: .contains, pattern: "", exclude: false))
    case .condition:
        return .compare(
            CompareCondition(
                by: by, aggregation: aggregation, op: .greaterOrEqual, value: .value(0)))
    case .top:
        return .topN(TopN(direction: .top, n: .value(10), by: by, aggregation: aggregation))
    case .relative:
        return .relativeDate(
            RelativeDateCondition(unit: .month, mode: .lastN, n: 3, includeNull: false))
    case .range: return .range(RangeCondition(includeNull: false))
    case .special: return .special(SpecialCondition(keep: .nonNull))
    }
}

// MARK: The checkbox list

/// A filter freshly dropped on Filters keeps everything: an empty exclude list
public func keepsEverything(_ condition: ListCondition) -> Bool {
    condition.exclude && condition.values.isEmpty
}

/// Which members are kept, given every member there is
public func keptMembers(_ condition: ListCondition, _ domain: [Scalar]) -> [Scalar] {
    let listed = Set(condition.values)
    return domain.filter { condition.exclude != listed.contains($0) }
}

public func isKept(_ value: Scalar, _ condition: ListCondition) -> Bool {
    condition.exclude != condition.values.contains(value)
}

/// Ticking or unticking one member. An include list stays an include list and an exclude list
/// stays an exclude list, so members that turn up later are treated the same way.
public func toggleMember(_ condition: ListCondition, _ value: Scalar) -> ListCondition {
    var copy = condition
    if let index = copy.values.firstIndex(of: value) {
        copy.values.remove(at: index)
    } else {
        copy.values.append(value)
    }
    return copy
}

/// "All": keep everything, members that appear later included
public func keepAll() -> ListCondition { ListCondition(values: [], exclude: true) }

/// "None": keep nothing
public func keepNone() -> ListCondition { ListCondition(values: [], exclude: false) }

/// Keep just these members, like "Only" next to one
public func keepOnly(_ values: [Scalar]) -> ListCondition {
    ListCondition(values: values, exclude: false)
}

// MARK: Text on screen

/// `plain` numbers have no thousands separator: a year reads 2023, not 2,023
public func formatValue(_ value: Scalar, plain: Bool = false) -> String {
    switch value {
    case .null: return "Null"
    case .bool(let flag): return flag ? "True" : "False"
    case .string(let text): return text.string
    case .number(let number):
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 4
        formatter.usesGroupingSeparator = !plain
        return formatter.string(from: NSNumber(value: number)) ?? String(number)
    }
}

private func unitName(_ unit: DateTrunc, plural: Bool) -> String {
    plural ? "\(unit.rawValue)s" : unit.rawValue
}

public func describeRelative(_ condition: RelativeDateCondition) -> String {
    let n = condition.n ?? 1
    let one = unitName(condition.unit, plural: false)
    let count = "\(n) \(unitName(condition.unit, plural: n != 1))"
    switch condition.mode {
    case .previous: return "Previous \(one)"
    case .this: return "This \(one)"
    case .next: return "Next \(one)"
    case .lastN: return "Last \(count)"
    case .nextN: return "Next \(count)"
    case .toDate: return "\(one.prefix(1).uppercased())\(one.dropFirst()) to date"
    }
}

private func boundText(_ bound: RangeBound?) -> String? {
    switch bound {
    case nil: nil
    case .number(let value)?: formatValue(.number(value))
    case .text(let text)?: text.string
    case .parameter(let reference)?: "[\(reference.parameter.string)]"
    }
}

private func comparisonText(_ op: Comparison) -> String {
    switch op {
    case .equal: "="
    case .notEqual: "≠"
    case .less: "<"
    case .lessOrEqual: "≤"
    case .greater: ">"
    case .greaterOrEqual: "≥"
    }
}

/// One line about what a filter keeps, for a card and the chip's tooltip. `date` is the
/// filter's date option: a date part's members are plain numbers.
public func describeCondition(
    _ condition: FilterCondition, _ dataSource: DataSource? = nil, date: DateOption? = nil
) -> String {
    func fieldName(_ id: Id) -> String {
        dataSource.flatMap { findField($0, id)?.name.string } ?? id.string
    }
    var isPart = false
    if case .part? = date { isPart = true }
    switch condition {
    case .list(let list):
        if keepsEverything(list) { return "All" }
        if !list.exclude && list.values.isEmpty { return "None" }
        let names = list.values.map { formatValue($0, plain: isPart) }
        let shown =
            names.count > 3
            ? "\(names.prefix(3).joined(separator: ", ")) +\(names.count - 3)"
            : names.joined(separator: ", ")
        return list.exclude ? "All except \(shown)" : shown
    case .range(let range):
        let text: String =
            switch (boundText(range.min), boundText(range.max)) {
            case (let min?, let max?): "\(min) to \(max)"
            case (let min?, nil): "At least \(min)"
            case (nil, let max?): "At most \(max)"
            case (nil, nil): "All non-null"
            }
        return range.includeNull ? "\(text), and null" : text
    case .special(let special):
        return special.keep == .null ? "Null values" : "Non-null values"
    case .wildcard(let wildcard):
        if wildcard.pattern.isEmpty { return "All" }
        let how =
            switch wildcard.mode {
            case .contains: "Contains"
            case .startsWith: "Starts with"
            case .endsWith: "Ends with"
            case .exact: "Is exactly"
            }
        return "\(wildcard.exclude ? "Not: " : "")\(how) “\(wildcard.pattern.string)”"
    case .relativeDate(let relative):
        return describeRelative(relative)
    case .topN(let top):
        let n: String =
            switch top.n {
            case .value(let value): "\(value)"
            case .parameter(let reference): "[\(reference.parameter.string)]"
            }
        let by = "\(top.aggregation.shortLabel)(\(fieldName(top.by)))"
        return "\(top.direction == .top ? "Top" : "Bottom") \(n) by \(by)"
    case .compare(let compare):
        let by = "\(compare.aggregation.shortLabel)(\(fieldName(compare.by)))"
        let value: String =
            switch compare.value {
            case .value(let number): formatValue(.number(number))
            case .parameter(let reference): "[\(reference.parameter.string)]"
            }
        return "\(by) \(comparisonText(compare.op)) \(value)"
    case .formula(let formula):
        return formula.formula.string
    case .tuples(let tuples):
        return "\(tuples.values.count) selected \(tuples.values.count == 1 ? "mark" : "marks")"
    }
}

/// The filter's name on screen: "Region", "YEAR(Order Date)", "SUM(Sales)"
public func filterTitle(_ filter: Filter, _ dataSource: DataSource) -> String {
    let name = findField(dataSource, filter.field)?.name.string ?? filter.field.string
    if let aggregation = filter.aggregation { return "\(aggregation.shortLabel)(\(name))" }
    switch filter.date {
    case .part(let part)?: return "\(part.rawValue.uppercased())(\(name))"
    case .trunc(let level)?: return "\(level.rawValue.uppercased())(\(name))"
    case .exact?, nil: return name
    }
}

/// What a range slider moves over. Dates move by whole days.
public enum RangeType: Hashable, Sendable {
    case number, date, datetime
}

/// The slider a field's range needs. An aggregate is a number, except MIN, MAX and friends of a
/// date, which stay dates.
public func rangeType(_ dataType: DataType?, _ aggregation: Aggregation?) -> RangeType {
    let keepsType = aggregation.map { [.min, .max, .attr, .median].contains($0) } ?? true
    if keepsType && dataType == .date { return .date }
    if keepsType && dataType == .datetime { return .datetime }
    return .number
}

// MARK: Relative dates

/// The days a relative date keeps, for the line under the control: "2026-09-01 to 2026-11-30".
/// The end shown is the last day kept, not the exclusive bound. Same rules as the compiler's
/// range (UTC calendar days, "last 3 months" includes this one). `nil` for hours, minutes and
/// seconds, and when the anchor is a parameter or isn't a date.
public func relativePreview(
    _ condition: RelativeDateCondition, today: String, weekStart: WeekStart
) -> String? {
    let anchorText: String
    switch condition.anchor {
    case .text(let text)?: anchorText = text.string
    case .parameter?: return nil
    case nil: anchorText = today
    }
    guard let anchor = CivilDate(iso: String(anchorText.prefix(10))) else { return nil }

    func start(_ date: CivilDate) -> CivilDate {
        switch condition.unit {
        case .year: CivilDate(year: date.year, month: 1, day: 1)!
        case .quarter: CivilDate(year: date.year, month: date.month - (date.month - 1) % 3, day: 1)!
        case .month: CivilDate(year: date.year, month: date.month, day: 1)!
        case .week: date.startOfWeek(weekStart: weekStart == .sunday ? 0 : 1)
        case .day, .hour, .minute, .second: date
        }
    }
    func add(_ date: CivilDate, _ count: Int) -> CivilDate {
        switch condition.unit {
        case .year: date.adding(years: count)
        case .quarter: date.adding(months: 3 * count)
        case .month: date.adding(months: count)
        case .week: date.adding(days: 7 * count)
        case .day, .hour, .minute, .second: date.adding(days: count)
        }
    }
    if [.hour, .minute, .second].contains(condition.unit) { return nil }

    let current = start(anchor)
    let n = condition.n ?? 1
    let range: (CivilDate, CivilDate) =
        switch condition.mode {
        case .previous: (add(current, -1), current)
        case .this: (current, add(current, 1))
        case .next: (add(current, 1), add(current, 2))
        case .lastN: (add(current, 1 - n), add(current, 1))
        case .nextN: (current, add(current, n))
        case .toDate: (current, anchor.adding(days: 1))
        }
    let from = range.0.iso
    let to = range.1.adding(days: -1).iso
    return from == to ? from : "\(from) to \(to)"
}
