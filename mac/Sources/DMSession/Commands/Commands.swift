import DMSpec

// The commands of src/ui/commands.ts, with the web's labels. Each wraps a DMSpec helper. The role,
// discrete/continuous and date-level commands follow when their helpers are ported to DMSpec.

/// A pill menu's aggregation: "Change SUM(Sales) to Average"
public func aggregationCommand(
    sheetId: Id, pillId: Id, title: String, aggregation: Aggregation
) -> Command {
    Command("Change \(title) to \(aggregationLabel(aggregation).name)") { workbook in
        try setAggregation(workbook, sheetId, pillId, aggregation)
    }
}

public func removePillCommand(sheetId: Id, pillId: Id, title: String) -> Command {
    Command("Remove \(title)") { workbook in try removeField(workbook, sheetId, pillId) }
}

/// Rows become Columns and the other way round, with the show-empty options (port of
/// `swapRowsColumns`). A sheet with neither shelf filled is left alone.
public func swapCommand(sheetId: Id) -> Command {
    Command("Swap Rows and Columns") { workbook in
        guard let index = workbook.sheets.firstIndex(where: { $0.id == sheetId }) else {
            throw SpecError("Unknown sheet \"\(sheetId)\"")
        }
        var after = workbook
        var sheet = after.sheets[index]
        if sheet.rows.isEmpty && sheet.columns.isEmpty { return workbook }
        swap(&sheet.rows, &sheet.columns)
        swap(&sheet.options.showEmptyRows, &sheet.options.showEmptyColumns)
        after.sheets[index] = sheet
        return after
    }
}

/// New Worksheet: a blank sheet at the end, shown right away
public func addSheetCommand(dataSourceId: Id) -> Command {
    Command(
        "Add sheet",
        apply: { workbook in try addSheet(workbook, NewSheet(dataSourceId: dataSourceId)) },
        select: { $0.order.last })
}

/// Opening a file starts a new workbook on it, with one empty sheet. It is an undo step, so an
/// accidental drop never loses the workbook that was open: undo brings it back.
public func openDataSourceCommand(_ dataSource: DataSource, fileName: String) -> Command {
    Command(
        "Open \(fileName)",
        apply: { _ in
            try addSheet(
                addDataSource(createWorkbook(), dataSource),
                NewSheet(dataSourceId: dataSource.id, id: "sheet1", name: "Sheet 1"))
        },
        select: { $0.order.first })
}
