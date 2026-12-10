import DMCore

// Changing one pill (port of src/spec/helpers/pills.ts): aggregation, role, discrete/continuous,
// date option, sort, table calc, dual axis, hidden members. A helper that changes nothing
// returns the workbook it was given, so the undo stack can skip it.

private struct PillContext {
    var sheet: Sheet
    var dataSource: DataSource
    var pill: Pill
    var field: Field
}

/// Look up the pill and its (stored) field. Measure Names / Measure Values have no settings to
/// change, so they are refused here.
private func pillContext(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws -> PillContext {
    let sheet = try getSheet(workbook, sheetId)
    let dataSource = try getSheetDataSource(workbook, sheet)
    let pill = try getPill(sheet, pillId).pill
    if isGeneratedField(pill.field) {
        throw SpecError("Measure Names and Measure Values have no settings to change")
    }
    return PillContext(
        sheet: sheet, dataSource: dataSource, pill: pill,
        field: try getField(dataSource, pill.field))
}

/// Replace one pill and tidy the sheet
private func changePill(_ workbook: Workbook, _ context: PillContext, _ update: (Pill) -> Pill)
    throws
    -> Workbook
{
    try updateSheet(workbook, context.sheet.id) { sheet in
        let next = updatePill(sheet, context.pill.id, update)
        return next == sheet ? sheet : cleanUpSheet(next, context.dataSource)
    }
}

/// Turn a pill into a measure or a dimension, like "Measure > Sum" or "Dimension" on the pill
/// menu. Settings that only make sense for the other role are dropped, and the kind goes back
/// to the default for the new role.
private func withRole(_ pill: Pill, _ field: Field, _ role: Role, _ aggregation: Aggregation? = nil)
    -> Pill
{
    var base = pill.removing(.role, .kind, .aggregation, .date, .tableCalc, .dualAxis)
    let roleOverride: Role? = role == field.role ? nil : role

    if role == .measure {
        base = base.removing(.sort, .subtotals, .hiddenValues)
        base.role = roleOverride
        base.aggregation = aggregation ?? pill.aggregation ?? field.defaultAggregation
        base.tableCalc = pill.tableCalc
        base.dualAxis = pill.dualAxis
        return base
    }
    base.role = roleOverride
    base.date = isDateType(field.dataType) ? (pill.date ?? .part(.year)) : nil
    return base
}

/// Pick an aggregation. On a dimension pill this also turns it into a measure.
public func setAggregation(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ aggregation: Aggregation
) throws -> Workbook {
    let context = try pillContext(workbook, sheetId, pillId)
    let resolved = resolvePill(context.pill, context.dataSource)
    if resolved?.role == .measure {
        if resolved?.aggregation == aggregation { return workbook }
        return try changePill(workbook, context) { pill in
            var copy = pill
            copy.aggregation = aggregation
            return copy
        }
    }
    return try changePill(workbook, context) { pill in
        withRole(pill, context.field, .measure, aggregation)
    }
}

/// Convert a pill to dimension or measure for this view only
public func setPillRole(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ role: Role) throws
    -> Workbook
{
    let context = try pillContext(workbook, sheetId, pillId)
    if resolvePill(context.pill, context.dataSource)?.role == role { return workbook }
    return try changePill(workbook, context) { pill in withRole(pill, context.field, role) }
}

/// The Discrete / Continuous switch. On a date pill it switches between the date part and the
/// date value at the same level (YEAR part <-> YEAR truncation), the way the date pill menu
/// does. Weekday has no truncation, so it only flips the kind.
public func toggleDiscreteContinuous(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id) throws
    -> Workbook
{
    let context = try pillContext(workbook, sheetId, pillId)
    let pill = context.pill
    let field = context.field
    guard let resolved = resolvePill(pill, context.dataSource) else { return workbook }
    let wanted: Kind = resolved.kind == .discrete ? .continuous : .discrete
    if wanted == .continuous && !canBeContinuous(field.dataType, aggregation: resolved.aggregation)
    {
        throw SpecError("A \(field.dataType.rawValue) field can only be discrete")
    }

    var next = pill.removing(.kind)
    switch pill.date {
    case .part(let part)? where part != .weekday && wanted == .continuous:
        if let level = DateTrunc(rawValue: part.rawValue) { next.date = .trunc(level) }
    case .trunc(let level)? where wanted == .discrete:
        if let part = DatePart(rawValue: level.rawValue) { next.date = .part(part) }
    default:
        break
    }
    if defaultKind(next, field) != wanted { next.kind = wanted }
    return try changePill(workbook, context) { _ in next }
}

/// Pick a date part or truncation for a date pill
public func setDateOption(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ date: DateOption
) throws -> Workbook {
    let context = try pillContext(workbook, sheetId, pillId)
    if !isDateType(context.field.dataType) {
        throw SpecError("Field \"\(quoted(context.field.id))\" is not a date")
    }
    if context.pill.date == date && context.pill.kind == nil { return workbook }
    return try changePill(workbook, context) { pill in
        var copy = pill.removing(.kind)
        copy.date = date
        return copy
    }
}

/// Set or clear (`nil`) how a dimension pill sorts its members
public func setSort(_ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ sort: Sort?) throws
    -> Workbook
{
    let context = try pillContext(workbook, sheetId, pillId)
    if context.pill.sort == sort { return workbook }
    return try changePill(workbook, context) { pill in
        var copy = pill
        copy.sort = sort
        return copy
    }
}

/// Set or clear (`nil`) a table calc on a measure pill
public func setTableCalc(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ tableCalc: TableCalc?
) throws -> Workbook {
    let context = try pillContext(workbook, sheetId, pillId)
    if tableCalc != nil && resolvePill(context.pill, context.dataSource)?.role != .measure {
        throw SpecError("Table calculations only apply to measures")
    }
    if context.pill.tableCalc == tableCalc { return workbook }
    return try changePill(workbook, context) { pill in
        var copy = pill
        copy.tableCalc = tableCalc
        return copy
    }
}

/// Turn dual axis on or off for a continuous pill on Rows/Columns. It shares the pane with the
/// continuous pill right before it on the same shelf.
public func setDualAxis(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ on: Bool, synchronized: Bool = false
) throws -> Workbook {
    let context = try pillContext(workbook, sheetId, pillId)
    let located = try getPill(context.sheet, pillId)

    if !on {
        if context.pill.dualAxis == nil { return workbook }
        return try changePill(workbook, context) { $0.removing(.dualAxis) }
    }

    guard case .shelf(let shelf, let index) = located.location, shelf == .rows || shelf == .columns
    else {
        throw SpecError("Dual axis needs a pill on Rows or Columns")
    }
    let pills = context.sheet.pills(on: shelf)
    func isContinuous(_ pill: Pill?) -> Bool {
        guard let pill else { return false }
        return resolvePill(pill, context.dataSource)?.kind == .continuous
    }
    let previous = index >= 1 && index - 1 < pills.count ? pills[index - 1] : nil
    if !isContinuous(previous) || !isContinuous(context.pill) {
        throw SpecError("Dual axis needs two continuous pills next to each other")
    }
    if context.pill.dualAxis?.synchronized == synchronized { return workbook }
    return try changePill(workbook, context) { pill in
        var copy = pill
        copy.dualAxis = DualAxis(synchronized: synchronized)
        return copy
    }
}

/// "Hide" members of a dimension pill (render only, not a filter). An empty list clears it.
public func setHiddenValues(
    _ workbook: Workbook, _ sheetId: Id, _ pillId: Id, _ values: [Scalar]
) throws -> Workbook {
    let context = try pillContext(workbook, sheetId, pillId)
    if (context.pill.hiddenValues ?? []) == values { return workbook }
    return try changePill(workbook, context) { pill in
        var copy = pill
        copy.hiddenValues = values.isEmpty ? nil : values
        return copy
    }
}
