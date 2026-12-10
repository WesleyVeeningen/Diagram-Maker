import DMCore
import DMSession
import DMSpec

// Commands of the Analytics pane (port of src/ui/analytics/commands.ts). Each drop, edit or
// removal is one command, so one undo step, and one that changes nothing adds no step. Adding
// and removing use the spec helpers; editing an item and the subtotal switch are plain updates
// of the sheet.

/// A sheet changed in place. An unknown sheet leaves the workbook as it is.
nonisolated private func updatingSheet(
    _ workbook: Workbook, _ sheetId: Id, _ update: (inout Sheet) -> Void
)
    -> Workbook
{
    guard let index = workbook.sheets.firstIndex(where: { $0.id == sheetId }) else {
        return workbook
    }
    var after = workbook
    update(&after.sheets[index])
    return after
}

/// Adds one or more items in one step ("Median with Quartiles" is a line and a band)
func addItemsCommand(sheetId: Id, label: String, items: [AnalyticsItem]) -> Command {
    Command("Add \(label)") { workbook in
        try items.reduce(workbook) { workbook, item in
            try addAnalyticsItem(workbook, sheetId, item)
        }
    }
}

func updateItemCommand(sheetId: Id, item: AnalyticsItem, label: String) -> Command {
    Command("Edit \(label)") { workbook in
        updatingSheet(workbook, sheetId) { sheet in
            guard let index = sheet.analytics.firstIndex(where: { $0.id == item.id }) else {
                return
            }
            sheet.analytics[index] = item
        }
    }
}

func removeItemCommand(sheetId: Id, itemId: Id, label: String) -> Command {
    Command("Remove \(label)") { workbook in
        guard let sheet = workbook.sheets.first(where: { $0.id == sheetId }),
            sheet.analytics.contains(where: { $0.id == itemId })
        else { return workbook }
        return try removeAnalyticsItem(workbook, sheetId, itemId)
    }
}

func totalsCommand(sheetId: Id, label: String, _ changes: TotalsChanges) -> Command {
    Command(label) { workbook in try setTotals(workbook, sheetId, changes) }
}

/// Subtotals on (or off) for each of these header pills on Rows and Columns
nonisolated func setSubtotals(_ workbook: Workbook, sheetId: Id, on: Bool, pillIds: [Id])
    -> Workbook
{
    updatingSheet(workbook, sheetId) { sheet in
        func flip(_ shelf: inout [Pill]) {
            for index in shelf.indices where pillIds.contains(shelf[index].id) {
                shelf[index].subtotals = on ? true : nil
            }
        }
        flip(&sheet.rows)
        flip(&sheet.columns)
    }
}

func subtotalsCommand(sheetId: Id, on: Bool, pillIds: [Id]) -> Command {
    Command(on ? "Add all subtotals" : "Remove all subtotals") { workbook in
        setSubtotals(workbook, sheetId: sheetId, on: on, pillIds: pillIds)
    }
}

/// Removing "Totals" from the view: grand totals off and every subtotal off, one step
func clearTotalsCommand(_ sheet: Sheet) -> Command {
    let pills = (sheet.rows + sheet.columns).map(\.id)
    let sheetId = sheet.id
    return Command("Remove totals") { workbook in
        let off = try setTotals(
            workbook, sheetId, TotalsChanges(rowGrandTotals: false, columnGrandTotals: false))
        return setSubtotals(off, sheetId: sheetId, on: false, pillIds: pills)
    }
}

/// The totals dialog's OK: grand totals, their sides, how they total and subtotals, one step
func editTotalsCommand(sheet: Sheet, totals: Totals, subtotals: Bool, subtotalPills: [Id])
    -> Command
{
    let sheetId = sheet.id
    let allPills = (sheet.rows + sheet.columns).map(\.id)
    return Command("Edit totals") { workbook in
        let changes = TotalsChanges(
            rowGrandTotals: totals.rowGrandTotals, columnGrandTotals: totals.columnGrandTotals,
            rowGrandTotalsAt: totals.rowGrandTotalsAt,
            columnGrandTotalsAt: totals.columnGrandTotalsAt, using: totals.using)
        let after = try setTotals(workbook, sheetId, changes)
        return setSubtotals(
            after, sheetId: sheetId, on: subtotals,
            pillIds: subtotals ? subtotalPills : allPills)
    }
}

/// Header pills a subtotal can go on: every discrete pill of a shelf but the innermost
func subtotalPills(_ sheet: Sheet, _ dataSource: DataSource) -> [Id] {
    func outer(_ shelf: [Pill]) -> [Id] {
        shelf.filter { resolvePill($0, dataSource)?.kind == .discrete }.dropLast().map(\.id)
    }
    return outer(sheet.rows) + outer(sheet.columns)
}

/// "Column grand totals, Subtotals": what the Totals row of the pane says, or nil for none
func totalsSummary(_ sheet: Sheet) -> String? {
    var parts: [String] = []
    if sheet.totals.columnGrandTotals { parts.append("Column grand totals") }
    if sheet.totals.rowGrandTotals { parts.append("Row grand totals") }
    if (sheet.rows + sheet.columns).contains(where: { $0.subtotals == true }) {
        parts.append("Subtotals")
    }
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
}
