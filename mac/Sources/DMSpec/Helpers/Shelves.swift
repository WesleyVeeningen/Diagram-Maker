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
