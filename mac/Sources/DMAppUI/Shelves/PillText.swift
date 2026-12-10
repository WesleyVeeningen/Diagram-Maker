import DMCore
import DMSpec

// How fields and pills are named on screen: "SUM(Sales)", "YEAR(Order Date)" (port of
// src/ui/labels.ts).

extension Aggregation {
    /// The short form a pill shows: SUM, CNTD, ...
    public var shortLabel: String {
        switch self {
        case .sum: "SUM"
        case .avg: "AVG"
        case .median: "MEDIAN"
        case .count: "CNT"
        case .countd: "CNTD"
        case .min: "MIN"
        case .max: "MAX"
        case .attr: "ATTR"
        case .stdev: "STDEV"
        case .stdevp: "STDEVP"
        case .var: "VAR"
        case .varp: "VARP"
        case .agg: "AGG"
        }
    }
}

/// The type icon of a field
public enum FieldIcon: Hashable, Sendable {
    case text, date, geo, number, calc

    /// SF Symbols, so there is no Tableau glyph anywhere
    var symbol: String {
        switch self {
        case .text: "text.alignleft"
        case .date: "calendar"
        case .geo: "mappin.and.ellipse"
        case .number: "number"
        case .calc: "function"
        }
    }
}

public func fieldIcon(_ field: Field?) -> FieldIcon {
    guard let field else { return .text }
    if case .calc = field { return .calc }
    if field.base.geoRole != nil { return .geo }
    if isDateType(field.dataType) { return .date }
    if field.dataType == .integer || field.dataType == .float { return .number }
    return .text
}

/// The parts of a pill label: an optional prefix in front of "(Field)"
public struct PillText: Hashable, Sendable {
    public var prefix: String?
    public var name: String
    public var kind: Kind
    /// The field behind it, for the type icon
    public var field: Field?
    /// A quick or edited table calc runs on it: the pill shows a Δ
    public var tableCalc = false

    public var icon: FieldIcon {
        prefix != nil && kind == .continuous ? .number : fieldIcon(field)
    }

    public var isMeasure: Bool { field?.role == .measure || (prefix != nil && kind == .continuous) }
}

public func pillText(_ pill: Pill, _ dataSource: DataSource) -> PillText {
    if pill.field == GeneratedField.measureNames {
        return PillText(name: "Measure Names", kind: .discrete)
    }
    if pill.field == GeneratedField.measureValues {
        return PillText(name: "Measure Values", kind: .continuous)
    }
    guard let resolved = resolvePill(pill, dataSource), let field = resolved.field else {
        return PillText(name: pill.field.string, kind: .discrete)
    }
    if resolved.role == .measure, let aggregation = resolved.aggregation {
        return PillText(
            prefix: aggregation.shortLabel, name: field.name.string, kind: resolved.kind,
            field: field, tableCalc: pill.tableCalc != nil)
    }
    return PillText(
        prefix: pill.date.flatMap(dateLabel), name: field.name.string, kind: resolved.kind,
        field: field)
}

/// The text of a field row dragged out of the data pane, as the pill it becomes
public func fieldText(_ field: Field, _ dataSource: DataSource) -> PillText {
    pillText(previewPill(field), dataSource)
}

private func dateLabel(_ date: DateOption) -> String? {
    switch date {
    case .part(let part): part.rawValue.uppercased()
    case .trunc(let level): level.rawValue.uppercased()
    case .exact: nil
    }
}

/// "SUM(Sales)" as plain text, for labels, menus and VoiceOver
public func pillTitle(_ text: PillText) -> String {
    text.prefix.map { "\($0)(\(text.name))" } ?? text.name
}

/// The pill a field gets when it is dropped, without an id yet. Mirrors addFieldToShelf:
/// measures take their default aggregation, dates come in as the YEAR part.
public func previewPill(_ field: Field) -> Pill {
    var pill = Pill(id: "", field: field.id)
    if field.role == .measure {
        pill.aggregation = field.defaultAggregation
    } else if isDateType(field.dataType) {
        pill.date = .part(.year)
    }
    return pill
}
