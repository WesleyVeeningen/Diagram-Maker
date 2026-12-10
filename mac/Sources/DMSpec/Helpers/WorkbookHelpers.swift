import DMCore

// Workbook-level helpers (port of src/spec/helpers/workbook.ts): create a workbook, add data
// sources, sheets and parameters, and remove a sheet with everything that points at it.

public func createWorkbook() -> Workbook {
    Workbook()
}

/// The data source comes from DMQuery, which infers its fields
public func addDataSource(_ workbook: Workbook, _ dataSource: DataSource) throws -> Workbook {
    if workbook.dataSources.contains(where: { $0.id == dataSource.id }) {
        throw SpecError("Data source \"\(quoted(dataSource.id))\" already exists")
    }
    var copy = workbook
    copy.dataSources.append(dataSource)
    return copy
}

/// A blank sheet: empty shelves, one Automatic Marks card, default options
public func emptySheet(id: Id, name: JSString, dataSourceId: Id) -> Sheet {
    Sheet(
        id: id, name: name, dataSourceId: dataSourceId, columns: [], rows: [], pages: [],
        filters: [], measureValues: [],
        layers: [MarksLayer(id: "l1", markType: .auto, encodings: Encodings())],
        options: SheetOptions(
            showEmptyRows: false, showEmptyColumns: false, stack: .auto, aggregateMeasures: true),
        totals: Totals(
            rowGrandTotals: false, columnGrandTotals: false, rowGrandTotalsAt: .right,
            columnGrandTotalsAt: .bottom, using: .automatic),
        analytics: [])
}

public struct NewSheet: Hashable, Sendable {
    public var dataSourceId: Id
    public var id: Id?
    public var name: JSString?

    public init(dataSourceId: Id, id: Id? = nil, name: JSString? = nil) {
        self.dataSourceId = dataSourceId
        self.id = id
        self.name = name
    }
}

/// Adds a blank sheet at the end of the tab order
public func addSheet(_ workbook: Workbook, _ options: NewSheet) throws -> Workbook {
    _ = try getDataSource(workbook, options.dataSourceId)
    let taken =
        workbook.sheets.map(\.id) + workbook.dashboards.map(\.id)
        + (workbook.stories ?? []).map(\.id)
    let id = options.id ?? nextId("sheet", taken: taken)
    if taken.contains(id) { throw SpecError("Id \"\(quoted(id))\" is already used") }

    let name = options.name ?? JSString("Sheet \(workbook.sheets.count + 1)")
    var copy = workbook
    copy.sheets.append(emptySheet(id: id, name: name, dataSourceId: options.dataSourceId))
    copy.order.append(id)
    return copy
}

public func renameSheet(_ workbook: Workbook, _ sheetId: Id, _ name: JSString) throws -> Workbook {
    if name.isBlank { throw SpecError("A sheet name cannot be empty") }
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.name = name
        return copy
    }
}

/// A parameter whose id may be left out
/// Removes the sheet and everything that points at it: its dashboard tiles, legends and filter
/// cards, actions left without sources or targets, and the filters those actions wrote on
/// other sheets
public func removeSheet(_ workbook: Workbook, _ sheetId: Id) throws -> Workbook {
    _ = try getSheet(workbook, sheetId)
    var withoutSheet = workbook
    withoutSheet.sheets.removeAll { $0.id == sheetId }
    withoutSheet.order.removeAll { $0 == sheetId }

    var withoutTiles = removeDashboardItems(withoutSheet) { item in
        switch item {
        case .sheet(let tile): tile.sheetId == sheetId
        case .legend(let tile): tile.sheetId == sheetId
        case .filterCard(let tile): tile.sheetId == sheetId
        case .navigation(let target, _): target == sheetId
        default: false
        }
    }

    func mentionsSheet(_ action: Action) -> Bool {
        if action.base.sources.contains(sheetId) { return true }
        switch action {
        case .filter(let filter): return filter.targets.contains(sheetId)
        case .highlight(let highlight): return highlight.targets.contains(sheetId)
        case .goToSheet(let goTo): return goTo.target == sheetId
        default: return false
        }
    }

    for index in withoutTiles.dashboards.indices {
        let dashboard = withoutTiles.dashboards[index]
        guard dashboard.actions.contains(where: mentionsSheet) else { continue }
        var actions: [Action] = []
        for action in dashboard.actions {
            guard mentionsSheet(action) else {
                actions.append(action)
                continue
            }
            let sources = action.base.sources.filter { $0 != sheetId }
            if sources.isEmpty { continue }
            var kept = action
            kept.base.sources = sources
            switch action {
            case .filter(var filter):
                filter.targets.removeAll { $0 == sheetId }
                if filter.targets.isEmpty { continue }
                filter.base.sources = sources
                actions.append(.filter(filter))
            case .highlight(var highlight):
                highlight.targets.removeAll { $0 == sheetId }
                if highlight.targets.isEmpty { continue }
                highlight.base.sources = sources
                actions.append(.highlight(highlight))
            case .goToSheet(let goTo):
                if goTo.target == sheetId { continue }
                actions.append(kept)
            default:
                actions.append(kept)
            }
        }
        withoutTiles.dashboards[index].actions = actions
    }

    // Filters written by actions that are gone go too
    let keptActions = Set(withoutTiles.dashboards.flatMap { $0.actions.map(\.id) })
    let droppedActions = workbook.dashboards.flatMap { $0.actions.map(\.id) }.filter {
        !keptActions.contains($0)
    }
    return removeActionFilters(withoutTiles, droppedActions)
}

public struct NewParameter: Hashable, Sendable {
    public var id: Id?
    public var name: JSString
    public var dataType: DataType
    public var value: Scalar
    public var allowed: ParameterAllowed
    public var onOpen: ParameterOnOpen?
    public var format: JSString?

    public init(
        id: Id? = nil, name: JSString, dataType: DataType, value: Scalar, allowed: ParameterAllowed,
        onOpen: ParameterOnOpen? = nil, format: JSString? = nil
    ) {
        self.id = id
        self.name = name
        self.dataType = dataType
        self.value = value
        self.allowed = allowed
        self.onOpen = onOpen
        self.format = format
    }
}

public func addParameter(_ workbook: Workbook, _ parameter: NewParameter) throws -> Workbook {
    let taken = workbook.parameters.map(\.id)
    let id = parameter.id ?? nextId("param", taken: taken)
    if taken.contains(id) { throw SpecError("Parameter \"\(quoted(id))\" already exists") }
    var copy = workbook
    copy.parameters.append(
        Parameter(
            id: id, name: parameter.name, dataType: parameter.dataType, value: parameter.value,
            allowed: parameter.allowed, onOpen: parameter.onOpen, format: parameter.format))
    return copy
}

/// Sets the current value. Checking it against the allowed values is validate()'s job.
public func setParameterValue(_ workbook: Workbook, _ parameterId: Id, _ value: Scalar) throws
    -> Workbook
{
    guard let index = workbook.parameters.firstIndex(where: { $0.id == parameterId }) else {
        throw SpecError("Unknown parameter \"\(quoted(parameterId))\"")
    }
    var copy = workbook
    copy.parameters[index].value = value
    return copy
}
