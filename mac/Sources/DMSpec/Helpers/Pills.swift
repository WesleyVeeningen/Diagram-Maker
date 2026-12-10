import DMCore

// Changing one pill (port of src/spec/helpers/pills.ts). Only `setAggregation`, which the first
// vertical slice needs, is here; the other pill helpers land with the rest of the spec.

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
