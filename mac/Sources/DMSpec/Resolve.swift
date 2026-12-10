import DMCore

// Read-only lookups over a workbook, and the default rules for pills (port of
// src/spec/resolve.ts). Every module asks these functions instead of re-implementing the
// fallbacks.

/// Generated fields every sheet has. They are never stored in a data source's field list. `$`
/// can't start a stored field id (validate() checks it), so these never clash.
public enum GeneratedField {
    public static let measureNames: Id = "$measure_names"
    public static let measureValues: Id = "$measure_values"

    public static func contains(_ fieldId: Id) -> Bool {
        fieldId == measureNames || fieldId == measureValues
    }
}

public func isGeneratedField(_ fieldId: Id) -> Bool {
    GeneratedField.contains(fieldId)
}

public func findDataSource(_ workbook: Workbook, _ id: Id) -> DataSource? {
    workbook.dataSources.first { $0.id == id }
}

public func findSheet(_ workbook: Workbook, _ id: Id) -> Sheet? {
    workbook.sheets.first { $0.id == id }
}

public func findField(_ dataSource: DataSource, _ id: Id) -> Field? {
    dataSource.fields.first { $0.id == id }
}

public func isDateType(_ dataType: DataType) -> Bool {
    dataType == .date || dataType == .datetime
}

/// Strings and booleans can only be discrete, unless they are counted (COUNT and COUNTD give
/// numbers)
public func canBeContinuous(_ dataType: DataType, aggregation: Aggregation? = nil) -> Bool {
    if aggregation == .count || aggregation == .countd { return true }
    return dataType != .string && dataType != .boolean
}

/// Where a pill sits on a sheet
public enum PillLocation: Hashable, Sendable {
    case shelf(ShelfName, index: Int)
    case marks(layerId: Id, encoding: EncodingName, index: Int)

    /// The shelf, when the pill is on one
    public var shelfName: ShelfName? {
        if case .shelf(let name, _) = self { return name }
        return nil
    }

    public var index: Int {
        switch self {
        case .shelf(_, let index): index
        case .marks(_, _, let index): index
        }
    }
}

public struct LocatedPill: Hashable, Sendable {
    public var pill: Pill
    public var location: PillLocation

    public init(pill: Pill, location: PillLocation) {
        self.pill = pill
        self.location = location
    }
}

extension Sheet {
    /// The pills of one shelf
    public func pills(on shelf: ShelfName) -> [Pill] {
        switch shelf {
        case .columns: columns
        case .rows: rows
        case .pages: pages
        case .measureValues: measureValues
        }
    }

    func setPills(_ pills: [Pill], on shelf: ShelfName) -> Sheet {
        var copy = self
        switch shelf {
        case .columns: copy.columns = pills
        case .rows: copy.rows = pills
        case .pages: copy.pages = pills
        case .measureValues: copy.measureValues = pills
        }
        return copy
    }
}

extension Encodings {
    public subscript(single encoding: SingleEncoding) -> Pill? {
        get {
            switch encoding {
            case .color: color
            case .size: size
            case .shape: shape
            case .path: path
            case .angle: angle
            }
        }
        set {
            switch encoding {
            case .color: color = newValue
            case .size: size = newValue
            case .shape: shape = newValue
            case .path: path = newValue
            case .angle: angle = newValue
            }
        }
    }

    public subscript(list encoding: ListEncoding) -> [Pill] {
        get {
            switch encoding {
            case .label: label
            case .detail: detail
            case .tooltip: tooltip
            }
        }
        set {
            switch encoding {
            case .label: label = newValue
            case .detail: detail = newValue
            case .tooltip: tooltip = newValue
            }
        }
    }
}

private func encodingPills(_ layer: MarksLayer) -> [LocatedPill] {
    var list: [LocatedPill] = []
    for encoding in SingleEncoding.allCases {
        if let pill = layer.encodings[single: encoding] {
            list.append(
                LocatedPill(
                    pill: pill,
                    location: .marks(layerId: layer.id, encoding: .single(encoding), index: 0)))
        }
    }
    for encoding in ListEncoding.allCases {
        for (index, pill) in layer.encodings[list: encoding].enumerated() {
            list.append(
                LocatedPill(
                    pill: pill,
                    location: .marks(layerId: layer.id, encoding: .list(encoding), index: index)))
        }
    }
    return list
}

/// Every pill on a sheet with its location: shelves first, then each Marks card
public func sheetPills(_ sheet: Sheet) -> [LocatedPill] {
    var list: [LocatedPill] = []
    for shelf in ShelfName.allCases {
        for (index, pill) in sheet.pills(on: shelf).enumerated() {
            list.append(LocatedPill(pill: pill, location: .shelf(shelf, index: index)))
        }
    }
    for layer in sheet.layers { list.append(contentsOf: encodingPills(layer)) }
    return list
}

public func findPill(_ sheet: Sheet, _ pillId: Id) -> LocatedPill? {
    sheetPills(sheet).first { $0.pill.id == pillId }
}

/// A pill with every default filled in
public struct ResolvedPill: Hashable, Sendable {
    public var pill: Pill
    /// `nil` for Measure Names / Measure Values
    public var field: Field?
    public var dataType: DataType
    public var role: Role
    public var kind: Kind
    /// Only for measures. `nil` for Measure Values (each measure has its own).
    public var aggregation: Aggregation?
}

/// The kind a pill gets when nothing overrides it:
/// - a date part is discrete, a truncation or exact date is continuous
/// - a pill converted to measure is continuous, converted to dimension is discrete
/// - otherwise the field's own kind
public func defaultKind(_ pill: Pill, _ field: Field) -> Kind {
    if let date = pill.date {
        if case .part = date { return .discrete }
        return .continuous
    }
    if let role = pill.role, role != field.role {
        return role == .measure ? .continuous : .discrete
    }
    return field.kind
}

/// `nil` when the pill's field doesn't exist in the data source
public func resolvePill(_ pill: Pill, _ dataSource: DataSource) -> ResolvedPill? {
    if pill.field == GeneratedField.measureNames {
        return ResolvedPill(pill: pill, dataType: .string, role: .dimension, kind: .discrete)
    }
    if pill.field == GeneratedField.measureValues {
        return ResolvedPill(pill: pill, dataType: .float, role: .measure, kind: .continuous)
    }

    guard let field = findField(dataSource, pill.field) else { return nil }
    let role = pill.role ?? field.role
    let kind = pill.kind ?? defaultKind(pill, field)
    let aggregation = role == .measure ? (pill.aggregation ?? field.defaultAggregation) : nil
    return ResolvedPill(
        pill: pill, field: field, dataType: field.dataType, role: role, kind: kind,
        aggregation: aggregation)
}
