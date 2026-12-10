import DMCalc
import DMCore
import DMSession
import DMSpec

// Commands for the data pane (port of src/ui/data-pane/commands.ts): new and edited bins, groups
// and sets, parameters and their values, hierarchies, renames, deletes and drilling. Each wraps a
// DMSpec helper or a DMCalc/Params function, so every change is one undo step.

/// A new bin, group or set, made by `newBinField` and friends
public func addFieldCommand(dataSourceId: Id, field: Field) -> Command {
    Command("Create \(field.name.string)") { workbook in
        try addField(workbook, dataSourceId, field)
    }
}

/// Edit a bin, group or set in place. Its id stays, so the pills on sheets follow along.
public func replaceFieldCommand(dataSourceId: Id, field: Field) -> Command {
    Command("Edit \(field.name.string)") { workbook in
        try replaceField(workbook, dataSourceId, field)
    }
}

public func addParameterCommand(_ parameter: NewParameter) -> Command {
    Command("Create \(parameter.name.string)") { workbook in try addParameter(workbook, parameter) }
}

public func replaceParameterCommand(_ parameter: Parameter) -> Command {
    Command("Edit \(parameter.name.string)") { workbook in
        try replaceParameter(workbook, parameter)
    }
}

/// A control's new value. It has no merge key: a slider writes once, when it is let go, so each
/// write is its own undo step.
public func parameterValueCommand(_ parameter: Parameter, _ value: Scalar) -> Command {
    Command("Set \(parameter.name.string)") { workbook in
        try setParameterValue(workbook, parameter.id, value)
    }
}

/// Drop a field onto another one in the data pane: a new hierarchy, or one level more
public func hierarchyDropCommand(dataSourceId: Id, dragged: Field, target: Field)
    -> Command
{
    Command("Add \(dragged.name.string) below \(target.name.string)") { workbook in
        try dropOnField(
            workbook, dataSourceId: dataSourceId, dragged: dragged.id, target: target.id)
    }
}

public func removeFromHierarchyCommand(dataSourceId: Id, field: Field) -> Command {
    Command("Remove \(field.name.string) from its hierarchy") { workbook in
        removeFromHierarchy(workbook, dataSourceId: dataSourceId, fieldId: field.id)
    }
}

public func renameFieldCommand(dataSourceId: Id, field: Field, to name: String)
    -> Command
{
    Command("Rename \(field.name.string)") { workbook in
        try renameField(workbook, dataSourceId, field.id, JSString(name.trimmedName))
    }
}

/// Delete for a bin, group or set (a calc goes through the calc editor's own delete, which
/// checks the calcs that read it)
public func deleteFieldCommand(dataSourceId: Id, field: Field) -> Command {
    Command("Delete \(field.name.string)") { workbook in
        try deleteDerivedField(workbook, dataSourceId, field.id)
    }
}

/// The + / − on a pill: which way it drills, and the command that does it. `nil` when the pill
/// has no level to drill to.
public func drillCommand(_ workbook: Workbook, sheetId: Id, pillId: Id, title: String)
    -> (control: DrillControl, command: Command)?
{
    guard let control = drillControl(workbook, sheetId: sheetId, pillId: pillId) else {
        return nil
    }
    let verb = control == .down ? "Drill down" : "Drill up"
    return (
        control,
        Command("\(verb) on \(title)") { workbook in
            try drill(workbook, sheetId: sheetId, pillId: pillId)
        }
    )
}
