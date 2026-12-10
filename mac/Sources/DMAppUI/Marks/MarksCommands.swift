import DMCore
import DMSession
import DMShowMe
import DMSpec

// Commands from the Marks card, the pill menu and Show Me (port of src/ui/marks/commands.ts and
// the pill commands of src/ui/commands.ts). Each wraps one spec helper, so each is one undo step,
// and one that changes nothing adds no step.

func setMarkTypeCommand(sheetId: Id, layerId: Id, markType: MarkType) -> Command {
    Command("Change mark type to \(markType.label)") { workbook in
        try setMarkType(workbook, sheetId, markType, layerId: layerId)
    }
}

/// Give a measure on Rows or Columns its own card, starting as a copy of All
func separateCardCommand(sheetId: Id, pillId: Id, title: String) -> Command {
    Command("Give \(title) its own marks") { workbook in
        try addMeasureLayer(workbook, sheetId, pillId)
    }
}

/// Drop a measure's own card: it draws with All again
func shareCardCommand(sheetId: Id, layerId: Id, title: String) -> Command {
    Command("Draw \(title) with the All marks") { workbook in
        try removeMeasureLayer(workbook, sheetId, layerId)
    }
}

/// Rebuild the sheet as a Show Me chart. Picking the chart the view already is adds no step.
func showMeCommand(sheetId: Id, suggestion: Suggestion) -> Command {
    Command("Show Me \(suggestion.label)") { workbook in
        guard let index = workbook.sheets.firstIndex(where: { $0.id == sheetId }) else {
            return workbook
        }
        var after = workbook
        after.sheets[index] = try suggestion.apply(workbook.sheets[index])
        return after
    }
}

/// The pill menu's Dimension and Measure: "Make SUM(Sales) a dimension"
func roleCommand(sheetId: Id, pillId: Id, title: String, role: Role) -> Command {
    Command("Make \(title) a \(role.rawValue)") { workbook in
        try setPillRole(workbook, sheetId, pillId, role)
    }
}

/// The pill menu's Discrete and Continuous: "Make YEAR(Order Date) continuous"
func kindCommand(sheetId: Id, pillId: Id, title: String, discrete: Bool) -> Command {
    Command("Make \(title) \(discrete ? "discrete" : "continuous")") { workbook in
        try toggleDiscreteContinuous(workbook, sheetId, pillId)
    }
}

/// A date level from the pill menu: a part like MONTH (discrete) or a value (continuous)
func dateCommand(sheetId: Id, pillId: Id, title: String, date: DateOption, label: String)
    -> Command
{
    Command("Change \(title) to \(label)") { workbook in
        try setDateOption(workbook, sheetId, pillId, date)
    }
}
