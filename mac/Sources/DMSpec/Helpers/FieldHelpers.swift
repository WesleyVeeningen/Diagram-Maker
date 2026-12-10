import DMCore

// Fields of a data source: calculated fields, groups, bins, sets, renames, defaults and
// hierarchies (port of src/spec/helpers/fields.ts). Changes here show up on every sheet that
// uses the data source.

/// Field names are what calc formulas refer to (`[Profit Ratio]`), so they must be unique
private func checkNameFree(_ dataSource: DataSource, _ name: JSString, exceptId: Id? = nil) throws {
    if name.isBlank { throw SpecError("A field name cannot be empty") }
    if dataSource.fields.contains(where: { $0.name == name && $0.id != exceptId }) {
        throw SpecError("A field called \"\(name.string)\" already exists")
    }
}

private func freeFieldId(_ dataSource: DataSource, _ prefix: String, _ id: Id?) throws -> Id {
    let taken = dataSource.fields.map(\.id)
    let fieldId = id ?? nextId(prefix, taken: taken)
    if taken.contains(fieldId) { throw SpecError("Field \"\(quoted(fieldId))\" already exists") }
    if fieldId.hasPrefix("$") { throw SpecError("Field ids starting with \"$\" are reserved") }
    return fieldId
}

/// Add any field (group, bin, set, column, calc). The id is made up when `id` isn't given; the
/// id inside `field` is then ignored.
public func addField(
    _ workbook: Workbook, _ dataSourceId: Id, _ field: Field, id: Id? = nil
) throws -> Workbook {
    let dataSource = try getDataSource(workbook, dataSourceId)
    try checkNameFree(dataSource, field.name)
    if let of = field.of { _ = try getField(dataSource, of) }
    var added = field
    added.base.id = try freeFieldId(dataSource, field.source, id)
    return try updateDataSource(workbook, dataSourceId) { dataSource in
        var copy = dataSource
        copy.fields.append(added)
        return copy
    }
}

public struct NewCalculatedField: Hashable, Sendable {
    public var id: Id?
    public var name: JSString
    public var formula: JSString
    /// What DMCalc's checker found for the formula
    public var dataType: DataType
    public var role: Role
    /// Default: measures continuous, dimensions discrete
    public var kind: Kind?
    /// Default: `agg` for a measure (the formula aggregates itself), `count` for a dimension
    public var defaultAggregation: Aggregation?

    public init(
        id: Id? = nil, name: JSString, formula: JSString, dataType: DataType, role: Role,
        kind: Kind? = nil, defaultAggregation: Aggregation? = nil
    ) {
        self.id = id
        self.name = name
        self.formula = formula
        self.dataType = dataType
        self.role = role
        self.kind = kind
        self.defaultAggregation = defaultAggregation
    }
}

public func addCalculatedField(
    _ workbook: Workbook, _ dataSourceId: Id, _ calc: NewCalculatedField
) throws -> Workbook {
    let base = FieldBase(
        id: calc.id ?? "", name: calc.name, dataType: calc.dataType, role: calc.role,
        kind: calc.kind ?? (calc.role == .measure ? .continuous : .discrete),
        defaultAggregation: calc.defaultAggregation ?? (calc.role == .measure ? .agg : .count))
    return try addField(
        workbook, dataSourceId, .calc(CalcField(base: base, formula: calc.formula)), id: calc.id)
}

/// What `updateCalculatedField` may change: whatever is set
public struct CalculatedFieldChanges: Hashable, Sendable {
    public var name: JSString?
    public var formula: JSString?
    public var dataType: DataType?
    public var role: Role?
    public var kind: Kind?
    public var defaultAggregation: Aggregation?

    public init(
        name: JSString? = nil, formula: JSString? = nil, dataType: DataType? = nil,
        role: Role? = nil, kind: Kind? = nil, defaultAggregation: Aggregation? = nil
    ) {
        self.name = name
        self.formula = formula
        self.dataType = dataType
        self.role = role
        self.kind = kind
        self.defaultAggregation = defaultAggregation
    }
}

/// Edit a calculated field's formula or what the checker found for it
public func updateCalculatedField(
    _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ changes: CalculatedFieldChanges
) throws -> Workbook {
    let dataSource = try getDataSource(workbook, dataSourceId)
    guard case .calc = try getField(dataSource, fieldId) else {
        throw SpecError("Field \"\(quoted(fieldId))\" is not a calculation")
    }
    if let name = changes.name { try checkNameFree(dataSource, name, exceptId: fieldId) }
    return try changeField(workbook, dataSourceId, fieldId) { field in
        guard case .calc(var calc) = field else { return field }
        if let name = changes.name { calc.base.name = name }
        if let formula = changes.formula { calc.formula = formula }
        if let dataType = changes.dataType { calc.base.dataType = dataType }
        if let role = changes.role { calc.base.role = role }
        if let kind = changes.kind { calc.base.kind = kind }
        if let aggregation = changes.defaultAggregation {
            calc.base.defaultAggregation = aggregation
        }
        return .calc(calc)
    }
}

private func changeField(
    _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ update: (Field) -> Field
) throws -> Workbook {
    try updateDataSource(workbook, dataSourceId) { dataSource in
        var copy = dataSource
        if let index = copy.fields.firstIndex(where: { $0.id == fieldId }) {
            copy.fields[index] = update(copy.fields[index])
        }
        return copy
    }
}

/// Renaming never touches sheets: they point at field ids, not names
public func renameField(_ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ name: JSString)
    throws -> Workbook
{
    let dataSource = try getDataSource(workbook, dataSourceId)
    _ = try getField(dataSource, fieldId)
    try checkNameFree(dataSource, name, exceptId: fieldId)
    return try changeField(workbook, dataSourceId, fieldId) { field in
        var copy = field
        copy.base.name = name
        return copy
    }
}

/// "Default Properties > Aggregation". Pills already in views keep their own aggregation.
public func setDefaultAggregation(
    _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ aggregation: Aggregation
) throws -> Workbook {
    let field = try getField(try getDataSource(workbook, dataSourceId), fieldId)
    if field.defaultAggregation == .agg && aggregation != .agg {
        throw SpecError("A calculation that aggregates itself keeps the AGG aggregation")
    }
    return try changeField(workbook, dataSourceId, fieldId) { field in
        var copy = field
        copy.base.defaultAggregation = aggregation
        return copy
    }
}

/// "Convert to Dimension/Measure" in the data pane. The kind follows the new role. A text or
/// boolean field turned into a measure is counted, so it can be continuous.
public func setFieldRole(
    _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ role: Role
) throws -> Workbook {
    _ = try getField(try getDataSource(workbook, dataSourceId), fieldId)
    return try changeField(workbook, dataSourceId, fieldId) { field in
        var copy = field
        copy.base.role = role
        if role == .dimension {
            copy.base.kind = .discrete
        } else {
            copy.base.kind = .continuous
            if !canBeContinuous(field.dataType, aggregation: field.defaultAggregation) {
                copy.base.defaultAggregation = .count
            }
        }
        return copy
    }
}

public func addHierarchy(
    _ workbook: Workbook, _ dataSourceId: Id, id: Id? = nil, name: JSString, levels: [Id]
) throws -> Workbook {
    let dataSource = try getDataSource(workbook, dataSourceId)
    if levels.count < 2 { throw SpecError("A hierarchy needs at least two levels") }
    for level in levels {
        _ = try getField(dataSource, level)
        if dataSource.hierarchies.contains(where: { $0.levels.contains(level) }) {
            throw SpecError("Field \"\(quoted(level))\" is already in a hierarchy")
        }
    }
    let taken = dataSource.hierarchies.map(\.id)
    let chosen = id ?? nextId("h", taken: taken)
    if taken.contains(chosen) { throw SpecError("Hierarchy \"\(quoted(chosen))\" already exists") }
    return try updateDataSource(workbook, dataSourceId) { dataSource in
        var copy = dataSource
        copy.hierarchies.append(Hierarchy(id: chosen, name: name, levels: levels))
        return copy
    }
}
