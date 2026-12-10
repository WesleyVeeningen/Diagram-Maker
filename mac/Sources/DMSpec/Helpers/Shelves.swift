import DMCore

// Putting fields on shelves and the Marks card, moving and removing them (port of
// src/spec/helpers/shelves.ts). The web names are `addFieldToShelf`, `removeField` and
// `moveField`; `removePill` and `movePill` are the same functions under the names the pills go
// by in the Mac code.

/// Optional settings for the new pill. Anything left out gets the field's default.
public struct NewPill: Hashable, Sendable {
    public var id: Id?
    public var role: Role?
    public var kind: Kind?
    public var aggregation: Aggregation?
    public var date: DateOption?

    public init(
        id: Id? = nil, role: Role? = nil, kind: Kind? = nil, aggregation: Aggregation? = nil,
        date: DateOption? = nil
    ) {
        self.id = id
        self.role = role
        self.kind = kind
        self.aggregation = aggregation
        self.date = date
    }
}

/// Build the pill a drop creates. Measures get their aggregation written down at drop time, so
/// later changes to the field's default don't change existing views. Dates come in as the
/// discrete YEAR part, like a fresh date drop.
private func buildPill(_ field: Field?, _ fieldId: FieldId, _ id: Id, _ options: NewPill) -> Pill {
    var pill = Pill(id: id, field: fieldId)
    guard let field else { return pill }

    let role = options.role ?? field.role
    if let optionRole = options.role, optionRole != field.role { pill.role = optionRole }
    if let kind = options.kind { pill.kind = kind }
    if role == .measure {
        pill.aggregation = options.aggregation ?? field.defaultAggregation
    } else if isDateType(field.dataType) {
        pill.date = options.date ?? .part(.year)
    }
    return pill
}

/// Drop a field from the data pane onto a shelf or the Marks card. Single-slot encodings
/// (color, size, shape, path, angle) replace their current pill. View rules are checked by
/// `canDrop` in the UI and by validate(), not here.
public func addFieldToShelf(
    _ workbook: Workbook, _ sheetId: Id, _ fieldId: FieldId, _ target: ShelfTarget,
    _ options: NewPill = NewPill()
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let dataSource = try getSheetDataSource(workbook, sheet)
    let field = isGeneratedField(fieldId) ? nil : try getField(dataSource, fieldId)

    let taken = sheetIds(sheet)
    let id = options.id ?? nextId("p", taken: taken)
    if taken.contains(id) {
        throw SpecError("Id \"\(quoted(id))\" is already used on \"\(quoted(sheetId))\"")
    }

    var pill = buildPill(field, fieldId, id, options)
    var isMeasureValuesCard = false
    if case .shelf(.measureValues, _) = target { isMeasureValuesCard = true }
    // Everything on the Measure Values card is a measure
    if isMeasureValuesCard, let field, pill.aggregation == nil {
        var asMeasure = options
        asMeasure.role = .measure
        pill = buildPill(field, fieldId, id, asMeasure)
    }
    if isMeasureValuesCard && fieldId == GeneratedField.measureValues {
        throw SpecError("Measure Values cannot go on its own card")
    }

    return try updateSheet(workbook, sheetId) { sheet in
        cleanUpSheet(try insertPill(sheet, pill, target), dataSource)
    }
}

/// Remove a pill (by pill id) from wherever it is on the sheet
public func removeField(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    _ = try getPill(sheet, pillId)
    let dataSource = try getSheetDataSource(workbook, sheet)
    return try updateSheet(workbook, sheetId) { sheet in
        cleanUpSheet(removePillById(sheet, pillId), dataSource)
    }
}

public func removePill(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws -> Workbook {
    try removeField(workbook, sheetId, pillId)
}

private func isSingleEncoding(_ encoding: EncodingName) -> Bool {
    encoding.isSingle
}

private func sameTarget(_ location: PillLocation, _ target: ShelfTarget, _ sheet: Sheet) -> Bool {
    switch (location, target) {
    case (.shelf(let shelf, let index), .shelf(let targetShelf, let targetIndex)):
        return shelf == targetShelf && targetIndex != nil && index == targetIndex
    case (
        .marks(let layerId, let encoding, let index),
        .marks(let targetEncoding, let targetLayer, let targetIndex)
    ):
        let wanted = targetLayer ?? sheet.layers[0].id
        if layerId != wanted || encoding != targetEncoding { return false }
        if isSingleEncoding(encoding) { return true }
        return targetIndex != nil && index == targetIndex
    default:
        return false
    }
}

/// Move a pill to another place (or another position on the same shelf). It keeps its id and
/// settings. `target.index` is the position in the list after the pill was taken out. Moving a
/// pill breaks its dual axis.
public func moveField(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ target: ShelfTarget
) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let located = try getPill(sheet, pillId)
    if sameTarget(located.location, target, sheet) { return workbook }
    if case .shelf(.measureValues, _) = target, located.pill.field == GeneratedField.measureValues {
        throw SpecError("Measure Values cannot go on its own card")
    }

    let dataSource = try getSheetDataSource(workbook, sheet)
    let moved = located.pill.removing(.dualAxis)
    return try updateSheet(workbook, sheetId) { sheet in
        cleanUpSheet(try insertPill(removePillById(sheet, pillId), moved, target), dataSource)
    }
}

public func movePill(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ target: ShelfTarget
) throws -> Workbook {
    try moveField(workbook, sheetId, pillId, target)
}

/// Swap the Rows and Columns shelves (and their Show Empty settings)
public func swapRowsColumns(_ workbook: Workbook, _ sheetId: Id) throws -> Workbook {
    try updateSheet(workbook, sheetId) { sheet in
        if sheet.rows.isEmpty && sheet.columns.isEmpty { return sheet }
        var copy = sheet
        copy.rows = sheet.columns
        copy.columns = sheet.rows
        copy.options.showEmptyRows = sheet.options.showEmptyColumns
        copy.options.showEmptyColumns = sheet.options.showEmptyRows
        return copy
    }
}

/// The built-in date hierarchy. Week and weekday sit outside it.
private let dateLevels: [DateTrunc] = [.year, .quarter, .month, .day, .hour, .minute, .second]

private func dateLevelOf(_ date: DateOption) -> DateTrunc? {
    switch date {
    case .trunc(let level): return level
    case .part(let part) where part != .weekday: return DateTrunc(rawValue: part.rawValue)
    default: return nil
    }
}

private func withDateLevel(_ date: DateOption, _ level: DateTrunc) -> DateOption {
    if case .trunc = date { return .trunc(level) }
    return .part(DatePart(rawValue: level.rawValue) ?? .year)
}

private func dateMode(_ date: DateOption) -> String {
    switch date {
    case .part: "part"
    case .trunc: "trunc"
    case .exact: "exact"
    }
}

/// Depth of a pill in its drill path, or `nil` when it isn't in one. Dates use the date
/// hierarchy, other fields the data source's hierarchies. Like `indexOf`, a level outside the
/// date hierarchy (week) has depth -1.
private func drillDepth(_ pill: Pill, _ dataSource: DataSource) -> (path: String, depth: Int)? {
    if let date = pill.date {
        guard let level = dateLevelOf(date) else { return nil }
        return (
            "date:\(pill.field.string):\(dateMode(date))", dateLevels.firstIndex(of: level) ?? -1
        )
    }
    guard let hierarchy = dataSource.hierarchies.first(where: { $0.levels.contains(pill.field) })
    else { return nil }
    return ("hierarchy:\(hierarchy.id.string)", hierarchy.levels.firstIndex(of: pill.field) ?? -1)
}

/// The list of pills a location belongs to (a shelf or a list encoding)
private func listAt(_ sheet: Sheet, _ location: PillLocation) throws -> [Pill] {
    switch location {
    case .shelf(let shelf, _): return sheet.pills(on: shelf)
    case .marks(let layerId, let encoding, _):
        guard case .list(let list) = encoding else {
            throw SpecError("Drilling only works on shelves and on Label, Detail and Tooltip")
        }
        return sheet.layers.first { $0.id == layerId }?.encodings[list: list] ?? []
    }
}

private func targetFor(_ location: PillLocation, _ index: Int) -> ShelfTarget {
    switch location {
    case .shelf(let shelf, _): .shelf(shelf, index: index)
    case .marks(let layerId, let encoding, _):
        .marks(encoding: encoding, layerId: layerId, index: index)
    }
}

/// Drill down: add the next level of the pill's hierarchy right after it, on the same shelf.
/// For dates: YEAR -> QUARTER -> MONTH -> DAY (-> HOUR -> MINUTE -> SECOND for datetimes).
/// Nothing happens when the next level is already there.
public func drillDown(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let dataSource = try getSheetDataSource(workbook, sheet)
    let located = try getPill(sheet, pillId)
    let pill = located.pill
    let list = try listAt(sheet, located.location)
    let id = nextId("p", taken: sheetIds(sheet))

    var next = Pill(id: id, field: pill.field)
    if let date = pill.date {
        let level = dateLevelOf(date)
        let field = try getField(dataSource, pill.field)
        let lastLevel: DateTrunc = field.dataType == .datetime ? .second : .day
        guard let level, level != lastLevel else {
            throw SpecError("This date level has no level below it")
        }
        let nextIndex = (dateLevels.firstIndex(of: level) ?? -1) + 1
        next.date = withDateLevel(date, dateLevels[nextIndex])
    } else {
        guard
            let hierarchy = dataSource.hierarchies.first(where: { $0.levels.contains(pill.field) }),
            let depth = hierarchy.levels.firstIndex(of: pill.field),
            depth != hierarchy.levels.count - 1
        else {
            throw SpecError("Field \"\(quoted(pill.field))\" has no level below it")
        }
        next.field = hierarchy.levels[depth + 1]
        let nextField = try getField(dataSource, next.field)
        if isDateType(nextField.dataType) { next.date = .part(.year) }
    }

    // Already drilled down
    let position = located.location.index + 1
    if position < list.count, list[position].field == next.field, list[position].date == next.date {
        return workbook
    }

    return try updateSheet(workbook, sheetId) { sheet in
        try insertPill(sheet, next, targetFor(located.location, position))
    }
}

/// Drill up: remove the deeper levels of the same hierarchy that follow this pill on its shelf
public func drillUp(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws -> Workbook {
    let sheet = try getSheet(workbook, sheetId)
    let dataSource = try getSheetDataSource(workbook, sheet)
    let located = try getPill(sheet, pillId)
    let pill = located.pill
    let list = try listAt(sheet, located.location)
    guard let own = drillDepth(pill, dataSource) else {
        throw SpecError("Pill \"\(quoted(pillId))\" is not part of a hierarchy")
    }

    // Collect the run of deeper levels right after the pill
    var deeper: [Id] = []
    for candidate in list.dropFirst(located.location.index + 1) {
        guard let depth = drillDepth(candidate, dataSource), depth.path == own.path,
            depth.depth > own.depth
        else { break }
        if candidate.date != nil && candidate.field != pill.field { break }
        deeper.append(candidate.id)
    }
    if deeper.isEmpty { return workbook }

    return try updateSheet(workbook, sheetId) { sheet in
        cleanUpSheet(deeper.reduce(sheet) { removePillById($0, $1) }, dataSource)
    }
}
