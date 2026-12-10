import DMCore

// Sheet filters (Filters shelf) and data source filters (extract and data source steps), port
// of src/spec/helpers/filters.ts.

/// Add a filter to a sheet. The id is made up when `id` isn't given; the id inside `filter` is
/// then ignored.
public func addFilter(
    _ workbook: Workbook, _ sheetId: Id, _ filter: Filter, id: Id? = nil
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    if !isGeneratedField(filter.field) {
        _ = try getField(try getSheetDataSource(workbook, sheet), filter.field)
    }
    let taken = sheetIds(sheet)
    let chosen = id ?? nextId("f", taken: taken)
    if taken.contains(chosen) {
        throw SpecError("Id \"\(quoted(chosen))\" is already used on \"\(quoted(sheetId))\"")
    }
    var added = filter
    added.id = chosen
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.filters.append(added)
        return copy
    }
}

private func unknownFilter(_ filterId: Id, _ sheetId: Id) -> SpecError {
    SpecError("Unknown filter \"\(quoted(filterId))\" on sheet \"\(quoted(sheetId))\"")
}

/// Removes the filter and its filter cards on dashboards
public func removeFilter(_ workbook: Workbook, _ sheetId: Id, _ filterId: Id) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    guard sheet.filters.contains(where: { $0.id == filterId }) else {
        throw unknownFilter(filterId, sheetId)
    }
    let withoutFilter = try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.filters.removeAll { $0.id == filterId }
        return copy
    }
    return removeDashboardItems(withoutFilter) { item in
        if case .filterCard(let card) = item {
            return card.sheetId == sheetId && card.filterId == filterId
        }
        return false
    }
}

private func changeFilter(
    _ workbook: Workbook, _ sheetId: Id, _ filterId: Id, _ update: (Filter) throws -> Filter
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    guard sheet.filters.contains(where: { $0.id == filterId }) else {
        throw unknownFilter(filterId, sheetId)
    }
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        if let index = copy.filters.firstIndex(where: { $0.id == filterId }) {
            copy.filters[index] = try update(copy.filters[index])
        }
        return copy
    }
}

/// "Add to context" / "Remove from context" and friends: only the stage changes. Moving to the
/// measure stage needs an aggregation, so it is refused without one.
public func setFilterStage(
    _ workbook: Workbook, _ sheetId: Id, _ filterId: Id, _ stage: FilterStage
) throws -> Workbook {
    try changeFilter(workbook, sheetId, filterId) { filter in
        if filter.stage == stage { return filter }
        if stage == .measure && filter.aggregation == nil {
            throw SpecError("A measure filter needs an aggregation")
        }
        var copy = filter
        copy.stage = stage
        return copy
    }
}

/// Replace what the filter keeps (the list, the range, the pattern, ...)
public func setFilterCondition(
    _ workbook: Workbook, _ sheetId: Id, _ filterId: Id, _ condition: FilterCondition
) throws -> Workbook {
    try changeFilter(workbook, sheetId, filterId) { filter in
        var copy = filter
        copy.condition = condition
        return copy
    }
}

/// Which list a data source filter goes in: `extract` (step 1) or `dataSource` (step 2)
public enum SourceFilterStep: Hashable, Sendable {
    case extract
    case dataSource
}

public func addDataSourceFilter(
    _ workbook: Workbook, _ dataSourceId: Id, _ step: SourceFilterStep, _ filter: SourceFilter,
    id: Id? = nil
) throws -> Workbook {
    let dataSource = try getDataSource(workbook, dataSourceId)
    _ = try getField(dataSource, filter.field)
    let taken = (dataSource.extractFilters + dataSource.dataSourceFilters).map(\.id)
    let chosen = id ?? nextId("dsf", taken: taken)
    if taken.contains(chosen) {
        throw SpecError("Id \"\(quoted(chosen))\" is already used on \"\(quoted(dataSourceId))\"")
    }
    var added = filter
    added.id = chosen
    return try updateDataSource(workbook, dataSourceId) { dataSource in
        var copy = dataSource
        switch step {
        case .extract: copy.extractFilters.append(added)
        case .dataSource: copy.dataSourceFilters.append(added)
        }
        return copy
    }
}

public func removeDataSourceFilter(_ workbook: Workbook, _ dataSourceId: Id, _ filterId: Id) throws
    -> Workbook
{
    let dataSource = try getDataSource(workbook, dataSourceId)
    let inExtract = dataSource.extractFilters.contains { $0.id == filterId }
    let inSource = dataSource.dataSourceFilters.contains { $0.id == filterId }
    if !inExtract && !inSource {
        throw SpecError(
            "Unknown data source filter \"\(quoted(filterId))\" on \"\(quoted(dataSourceId))\"")
    }
    return try updateDataSource(workbook, dataSourceId) { dataSource in
        var copy = dataSource
        if inExtract {
            copy.extractFilters.removeAll { $0.id == filterId }
        } else {
            copy.dataSourceFilters.removeAll { $0.id == filterId }
        }
        return copy
    }
}
