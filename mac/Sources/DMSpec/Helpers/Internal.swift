import DMCore

// Shared plumbing for the helpers (port of src/spec/helpers/internal.ts): lookups that throw
// and updates by id.

/// Thrown when a helper is called with an id that doesn't exist or an action that doesn't
/// apply. These are programming errors: the UI should have prevented them. The message is the
/// web's, word for word, and the helper goldens record it.
public struct SpecError: Error, Hashable, Sendable, CustomStringConvertible {
    public var message: String

    public init(_ message: String) {
        self.message = message
    }

    public var description: String { message }
}

/// A JavaScript template literal's `${id}`: the text of an id inside a message
func quoted(_ id: Id) -> String { id.string }

func getSheet(_ workbook: Workbook, _ sheetId: Id) throws -> Sheet {
    guard let sheet = workbook.sheets.first(where: { $0.id == sheetId }) else {
        throw SpecError("Unknown sheet \"\(quoted(sheetId))\"")
    }
    return sheet
}

func getDataSource(_ workbook: Workbook, _ dataSourceId: Id) throws -> DataSource {
    guard let dataSource = findDataSource(workbook, dataSourceId) else {
        throw SpecError("Unknown data source \"\(quoted(dataSourceId))\"")
    }
    return dataSource
}

func getSheetDataSource(_ workbook: Workbook, _ sheet: Sheet) throws -> DataSource {
    try getDataSource(workbook, sheet.dataSourceId)
}

func getField(_ dataSource: DataSource, _ fieldId: Id) throws -> Field {
    guard let field = findField(dataSource, fieldId) else {
        throw SpecError(
            "Unknown field \"\(quoted(fieldId))\" in data source \"\(quoted(dataSource.id))\"")
    }
    return field
}

func getPill(_ sheet: Sheet, _ pillId: Id) throws -> LocatedPill {
    guard let located = findPill(sheet, pillId) else {
        throw SpecError("Unknown pill \"\(quoted(pillId))\" on sheet \"\(quoted(sheet.id))\"")
    }
    return located
}

/// Change the sheet with this id. Throws when there is none.
func updateSheet(_ workbook: Workbook, _ sheetId: Id, _ update: (Sheet) throws -> Sheet) throws
    -> Workbook
{
    _ = try getSheet(workbook, sheetId)
    var copy = workbook
    for index in copy.sheets.indices where copy.sheets[index].id == sheetId {
        copy.sheets[index] = try update(copy.sheets[index])
        break
    }
    return copy
}

/// A copy of `value` without the optional key: what `omit(pill, 'dualAxis')` does
extension Pill {
    func removing(_ keys: PillKey...) -> Pill {
        var copy = self
        for key in keys {
            switch key {
            case .role: copy.role = nil
            case .kind: copy.kind = nil
            case .aggregation: copy.aggregation = nil
            case .date: copy.date = nil
            case .tableCalc: copy.tableCalc = nil
            case .sort: copy.sort = nil
            case .hiddenValues: copy.hiddenValues = nil
            case .subtotals: copy.subtotals = nil
            case .dualAxis: copy.dualAxis = nil
            }
        }
        return copy
    }
}

enum PillKey {
    case role, kind, aggregation, date, tableCalc, sort, hiddenValues, subtotals, dualAxis
}

func getDashboard(_ workbook: Workbook, _ dashboardId: Id) throws -> Dashboard {
    guard let dashboard = workbook.dashboards.first(where: { $0.id == dashboardId }) else {
        throw SpecError("Unknown dashboard \"\(quoted(dashboardId))\"")
    }
    return dashboard
}

/// Change the data source with this id. Throws when there is none.
func updateDataSource(
    _ workbook: Workbook, _ dataSourceId: Id, _ update: (DataSource) throws -> DataSource
) throws -> Workbook {
    _ = try getDataSource(workbook, dataSourceId)
    var copy = workbook
    if let index = copy.dataSources.firstIndex(where: { $0.id == dataSourceId }) {
        copy.dataSources[index] = try update(copy.dataSources[index])
    }
    return copy
}

/// Change the dashboard with this id. Throws when there is none.
func updateDashboard(
    _ workbook: Workbook, _ dashboardId: Id, _ update: (Dashboard) throws -> Dashboard
) throws -> Workbook {
    _ = try getDashboard(workbook, dashboardId)
    var copy = workbook
    if let index = copy.dashboards.firstIndex(where: { $0.id == dashboardId }) {
        copy.dashboards[index] = try update(copy.dashboards[index])
    }
    return copy
}
