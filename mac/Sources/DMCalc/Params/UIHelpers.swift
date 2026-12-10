import DMCore
import DMSpec

// Pure helpers for the data pane's dialogs (port of the `apply` halves of
// src/ui/data-pane/commands.ts, plus what DMSpec has no helper for): editing a bin, group or set
// in place, editing a parameter, deleting a bin, group or set, and the next free parameter name.

/// Edit a bin, group or set in place. Its id stays, so the pills on sheets follow along. The
/// name must stay unique; an unchanged field hands back the same workbook.
public func replaceField(_ workbook: Workbook, _ dataSourceId: Id, _ field: Field) throws
    -> Workbook
{
    guard let dsIndex = workbook.dataSources.firstIndex(where: { $0.id == dataSourceId }) else {
        throw SpecError("Unknown data source \"\(dataSourceId.string)\"")
    }
    let dataSource = workbook.dataSources[dsIndex]
    guard let index = dataSource.fields.firstIndex(where: { $0.id == field.id }) else {
        throw SpecError("Unknown field \"\(field.id.string)\"")
    }
    if dataSource.fields[index] == field { return workbook }
    if field.name.string.trimmedName.isEmpty { throw SpecError("A field name cannot be empty") }
    if dataSource.fields.contains(where: { $0.name == field.name && $0.id != field.id }) {
        throw SpecError("A field called \"\(field.name.string)\" already exists")
    }
    if let of = field.of, of == field.id || findField(dataSource, of) == nil {
        throw SpecError("Unknown field \"\(of.string)\"")
    }
    var copy = workbook
    copy.dataSources[dsIndex].fields[index] = field
    return copy
}

/// Edit a parameter in place, keeping its id so calcs and controls follow along
public func replaceParameter(_ workbook: Workbook, _ parameter: Parameter) throws -> Workbook {
    guard let index = workbook.parameters.firstIndex(where: { $0.id == parameter.id }) else {
        throw SpecError("Unknown parameter \"\(parameter.id.string)\"")
    }
    if workbook.parameters[index] == parameter { return workbook }
    if let problem = parameterNameError(
        workbook.parameters, parameter.name.string, exceptId: parameter.id)
    {
        throw SpecError(problem)
    }
    var copy = workbook
    copy.parameters[index] = parameter
    return copy
}

/// "Parameter 1", or the first number not taken (ignoring case)
public func freeParameterName(_ parameters: [Parameter]) -> String {
    let taken = Set(parameters.map { $0.name.string.lowercased() })
    var n = 1
    while taken.contains("parameter \(n)") { n += 1 }
    return "Parameter \(n)"
}

/// The data pane's Delete for a bin, group or set: the pills and filters that use it go, it
/// leaves its hierarchy, and the field goes. A field something else is built on (a bin of it, a
/// combined set) is refused, with that something named.
public func deleteDerivedField(_ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id) throws
    -> Workbook
{
    guard let dataSource = findDataSource(workbook, dataSourceId) else {
        throw SpecError("Unknown data source \"\(dataSourceId.string)\"")
    }
    guard let field = findField(dataSource, fieldId) else {
        throw SpecError("Unknown field \"\(fieldId.string)\"")
    }
    switch field {
    case .bin, .group, .set: break
    case .column, .calc: throw SpecError("“\(field.name.string)” is not a bin, group or set")
    }
    for other in dataSource.fields where other.id != fieldId {
        var usesIt = other.of == fieldId
        if case .set(let set) = other, case .combined(let combined) = set.definition {
            usesIt = usesIt || combined.left == fieldId || combined.right == fieldId
        }
        if usesIt {
            throw SpecError(
                "“\(other.name.string)” uses “\(field.name.string)”. Change or delete it first.")
        }
    }

    var after = removeFromHierarchy(workbook, dataSourceId: dataSourceId, fieldId: fieldId)
    for sheet in workbook.sheets where sheet.dataSourceId == dataSourceId {
        for located in sheetPills(sheet) where located.pill.field == fieldId {
            after = try removePill(after, sheet.id, located.pill.id)
        }
        for filter in sheet.filters where filter.field == fieldId {
            after = try removeFilter(after, sheet.id, filter.id)
        }
    }
    for filter in dataSource.dataSourceFilters where filter.field == fieldId {
        after = try removeDataSourceFilter(after, dataSourceId, filter.id)
    }
    guard let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) else {
        throw SpecError("Unknown data source \"\(dataSourceId.string)\"")
    }
    after.dataSources[index].fields.removeAll { $0.id == fieldId }
    after.dataSources[index].extractFilters.removeAll { $0.field == fieldId }

    // Anything else that still points at the field shows up as a new validation error
    let before = Set(validate(workbook).filter { $0.severity == .error }.map(\.message))
    if let left = validate(after).first(where: {
        $0.severity == .error && !before.contains($0.message)
    }) {
        throw SpecError("“\(field.name.string)” is still in use: \(left.message)")
    }
    return after
}
