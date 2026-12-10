import DMCore

// The Marks card and sheet-wide settings: mark type, per-measure cards, options, totals and
// analytics items (port of src/spec/helpers/marks.ts).

/// Change the mark type of one Marks card (the first one when no layer is given)
public func setMarkType(
    _ workbook: Workbook, _ sheetId: Id, _ markType: MarkType, layerId: Id? = nil
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let id = layerId ?? sheet.layers[0].id
    guard let layer = sheet.layers.first(where: { $0.id == id }) else {
        throw SpecError("Unknown marks layer \"\(quoted(id))\" on sheet \"\(quoted(sheetId))\"")
    }
    if layer.markType == markType { return workbook }
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        if let index = copy.layers.firstIndex(where: { $0.id == id }) {
            copy.layers[index].markType = markType
        }
        return copy
    }
}

/// Give one Rows/Columns measure its own Marks card, starting as a copy of the first card.
/// Copied pills get new ids. Does nothing when the measure already has its own card.
public func addMeasureLayer(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, id: Id? = nil
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let located = try getPill(sheet, pillId)
    guard case .shelf(let shelf, _) = located.location, shelf == .rows || shelf == .columns else {
        throw SpecError("Only a measure on Rows or Columns can have its own Marks card")
    }
    if sheet.layers.contains(where: { $0.pillId == pillId }) { return workbook }

    let taken = sheetIds(sheet)
    let layerId = id ?? nextId("l", taken: taken)
    if taken.contains(layerId) {
        throw SpecError("Id \"\(quoted(layerId))\" is already used on \"\(quoted(sheetId))\"")
    }

    // Copy the first card with fresh pill ids
    let base = sheet.layers[0]
    var used = taken + [layerId]
    func copy(_ pill: Pill) -> Pill {
        var copied = pill
        copied.id = nextId("p", taken: used)
        used.append(copied.id)
        return copied
    }
    var encodings = Encodings()
    encodings.color = base.encodings.color.map(copy)
    encodings.size = base.encodings.size.map(copy)
    encodings.shape = base.encodings.shape.map(copy)
    encodings.path = base.encodings.path.map(copy)
    encodings.angle = base.encodings.angle.map(copy)
    encodings.label = base.encodings.label.map(copy)
    encodings.detail = base.encodings.detail.map(copy)
    encodings.tooltip = base.encodings.tooltip.map(copy)
    let layer = MarksLayer(
        id: layerId, pillId: pillId, markType: base.markType, encodings: encodings)
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.layers.append(layer)
        return copy
    }
}

/// Remove a per-measure Marks card; that measure falls back to the first card
public func removeMeasureLayer(_ workbook: Workbook, _ sheetId: Id, _ layerId: Id) throws
    -> Workbook
{
    let sheet = try getSheet(workbook, sheetId)
    guard let index = sheet.layers.firstIndex(where: { $0.id == layerId }) else {
        throw SpecError(
            "Unknown marks layer \"\(quoted(layerId))\" on sheet \"\(quoted(sheetId))\"")
    }
    if index == 0 { throw SpecError("The first Marks card cannot be removed") }
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.layers.removeAll { $0.id == layerId }
        return copy
    }
}

/// Some sheet options to change (Show Empty Rows, stacking, aggregate measures): what is set
public struct SheetOptionsChanges: Hashable, Sendable {
    public var showEmptyRows: Bool?
    public var showEmptyColumns: Bool?
    public var stack: StackMode?
    public var aggregateMeasures: Bool?

    public init(
        showEmptyRows: Bool? = nil, showEmptyColumns: Bool? = nil, stack: StackMode? = nil,
        aggregateMeasures: Bool? = nil
    ) {
        self.showEmptyRows = showEmptyRows
        self.showEmptyColumns = showEmptyColumns
        self.stack = stack
        self.aggregateMeasures = aggregateMeasures
    }
}

public func setSheetOptions(
    _ workbook: Workbook, _ sheetId: Id, _ changes: SheetOptionsChanges
) throws -> Workbook {
    try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        if let value = changes.showEmptyRows { copy.options.showEmptyRows = value }
        if let value = changes.showEmptyColumns { copy.options.showEmptyColumns = value }
        if let value = changes.stack { copy.options.stack = value }
        if let value = changes.aggregateMeasures { copy.options.aggregateMeasures = value }
        return copy
    }
}

/// Some grand totals settings to change: what is set
public struct TotalsChanges: Hashable, Sendable {
    public var rowGrandTotals: Bool?
    public var columnGrandTotals: Bool?
    public var rowGrandTotalsAt: GrandTotalSide?
    public var columnGrandTotalsAt: ColumnTotalSide?
    public var using: TotalsUsing?

    public init(
        rowGrandTotals: Bool? = nil, columnGrandTotals: Bool? = nil,
        rowGrandTotalsAt: GrandTotalSide? = nil, columnGrandTotalsAt: ColumnTotalSide? = nil,
        using: TotalsUsing? = nil
    ) {
        self.rowGrandTotals = rowGrandTotals
        self.columnGrandTotals = columnGrandTotals
        self.rowGrandTotalsAt = rowGrandTotalsAt
        self.columnGrandTotalsAt = columnGrandTotalsAt
        self.using = using
    }
}

public func setTotals(_ workbook: Workbook, _ sheetId: Id, _ changes: TotalsChanges) throws
    -> Workbook
{
    try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        if let value = changes.rowGrandTotals { copy.totals.rowGrandTotals = value }
        if let value = changes.columnGrandTotals { copy.totals.columnGrandTotals = value }
        if let value = changes.rowGrandTotalsAt { copy.totals.rowGrandTotalsAt = value }
        if let value = changes.columnGrandTotalsAt { copy.totals.columnGrandTotalsAt = value }
        if let value = changes.using { copy.totals.using = value }
        return copy
    }
}

extension AnalyticsItem {
    /// The same item under another id
    func withId(_ id: Id) -> AnalyticsItem {
        switch self {
        case .referenceLine(var item):
            item.placement.id = id
            return .referenceLine(item)
        case .referenceBand(var item):
            item.placement.id = id
            return .referenceBand(item)
        case .distributionBand(var item):
            item.placement.id = id
            return .distributionBand(item)
        case .boxPlot(var item):
            item.placement.id = id
            return .boxPlot(item)
        case .trendLine(var item):
            item.id = id
            return .trendLine(item)
        case .forecast(var item):
            item.id = id
            return .forecast(item)
        case .cluster(var item):
            item.id = id
            return .cluster(item)
        }
    }
}

/// Add an analytics item. The id is made up when `id` isn't given; the id inside `item` is then
/// ignored.
public func addAnalyticsItem(
    _ workbook: Workbook, _ sheetId: Id, _ item: AnalyticsItem, id: Id? = nil
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let taken = sheetIds(sheet)
    let chosen = id ?? nextId("a", taken: taken)
    if taken.contains(chosen) {
        throw SpecError("Id \"\(quoted(chosen))\" is already used on \"\(quoted(sheetId))\"")
    }
    let added = item.withId(chosen)
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.analytics.append(added)
        return copy
    }
}

public func removeAnalyticsItem(_ workbook: Workbook, _ sheetId: Id, _ itemId: Id) throws
    -> Workbook
{
    let sheet = try getSheet(workbook, sheetId)
    guard sheet.analytics.contains(where: { $0.id == itemId }) else {
        throw SpecError(
            "Unknown analytics item \"\(quoted(itemId))\" on sheet \"\(quoted(sheetId))\"")
    }
    return try updateSheet(workbook, sheetId) { sheet in
        var copy = sheet
        copy.analytics.removeAll { $0.id == itemId }
        return copy
    }
}
