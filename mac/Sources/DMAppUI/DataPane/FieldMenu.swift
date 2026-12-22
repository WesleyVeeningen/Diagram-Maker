import DMCalc
import DMCore
import DMSpec
import SwiftUI

// The right-click menu of a field in the data pane (port of src/ui/data-pane/FieldActions.tsx):
// create bins, a group or a set from it, edit the bins, group, set or calc it is, combine sets,
// make or leave a hierarchy, rename and delete. Every item runs through the window's
// DataPaneEditor, so a test drives the same calls.

/// What the menu offers for a field, as plain data a test can read
public struct FieldMenuItems: Hashable, Sendable {
    public var canBin: Bool
    public var canGroup: Bool
    public var canMakeSet: Bool
    /// "Edit Bins…", "Edit Group…", "Edit Set…", "Edit Calculation…"; nil for a column
    public var editLabel: String?
    public var canCombine: Bool
    public var inHierarchy: Bool
    /// Fields this one can be put below, making or growing a hierarchy (the data pane's drop)
    public var hierarchyTargets: [Field]
    public var canDelete: Bool

    public init(_ field: Field, _ dataSource: DataSource) {
        canBin = DMCalc.canBin(field)
        canGroup = DMCalc.canGroup(field)
        canMakeSet = DMCalc.canMakeSet(field)
        switch field {
        case .bin: editLabel = "Edit Bins…"
        case .group: editLabel = "Edit Group…"
        case .set: editLabel = "Edit Set…"
        case .calc: editLabel = "Edit Calculation…"
        case .column: editLabel = nil
        }
        if case .set(let set) = field {
            canCombine = dataSource.fields.contains { other in
                if case .set(let candidate) = other {
                    return candidate.of == set.of && candidate.base.id != set.base.id
                }
                return false
            }
        } else {
            canCombine = false
        }
        inHierarchy = hierarchyOf(dataSource, field.id) != nil
        hierarchyTargets =
            field.role == .dimension
            ? dataSource.fields.filter {
                $0.role == .dimension && $0.id != field.id && $0.base.hidden != true
            } : []
        if case .column = field { canDelete = false } else { canDelete = true }
    }
}

struct FieldMenu: View {
    let field: Field
    let dataSource: DataSource
    let editor: DataPaneEditor

    var body: some View {
        let items = FieldMenuItems(field, dataSource)
        let (id, source) = (field.id, dataSource.id)
        if items.canBin || items.canGroup || items.canMakeSet {
            Menu("Create") {
                Button("Bins…") { editor.createBins(of: id, in: source) }
                    .disabled(!items.canBin)
                Button("Group…") { editor.createGroup(of: id, in: source) }
                    .disabled(!items.canGroup)
                Button("Set…") { editor.createSet(of: id, in: source) }
                    .disabled(!items.canMakeSet)
            }
        }
        if editor.canEditCalcs {
            Button("Create Calculated Field…") { editor.openCalcEditor(dataSourceId: source) }
        }
        if let label = items.editLabel {
            Button(label) { editor.edit(id, in: source) }
                .disabled(field.source == "calc" && !editor.canEditCalcs)
        }
        if items.canCombine {
            Button("Create Combined Set…") { editor.combine(id, in: source) }
        }
        Divider()
        if !items.hierarchyTargets.isEmpty {
            Menu("Add to Hierarchy Below") {
                ForEach(items.hierarchyTargets, id: \.id) { target in
                    Button(target.name.string) {
                        editor.dropOnField(id, onto: target.id, in: source)
                    }
                }
            }
        }
        if items.inHierarchy {
            Button("Remove from Hierarchy") { editor.removeFromHierarchy(id, in: source) }
        }
        Divider()
        Button("Rename…") { editor.rename(id, in: source) }
        if items.canDelete {
            Button("Delete") { editor.delete(id, in: source) }
        }
    }
}

/// The menu of a parameter row
struct ParameterMenu: View {
    let parameter: Parameter
    let editor: DataPaneEditor

    var body: some View {
        Button("Edit Parameter…") { editor.editParameter(parameter.id) }
        Button("Create Parameter…") { editor.createParameter() }
    }
}

/// The data pane's own menu, for its empty space and the Parameters heading
struct DataPaneMenu: View {
    let dataSource: DataSource
    let editor: DataPaneEditor

    var body: some View {
        if editor.canEditCalcs {
            Button("Create Calculated Field…") {
                editor.openCalcEditor(dataSourceId: dataSource.id)
            }
        }
        Button("Create Parameter…") { editor.createParameter() }
    }
}

extension View {
    /// The field row's right-click menu, when the window has a data pane editor
    func fieldMenu(_ field: Field, _ dataSource: DataSource) -> some View {
        modifier(FieldMenuModifier(field: field, dataSource: dataSource))
    }

    func parameterMenu(_ parameter: Parameter) -> some View {
        modifier(ParameterMenuModifier(parameter: parameter))
    }

    func dataPaneMenu(_ dataSource: DataSource) -> some View {
        modifier(DataPaneMenuModifier(dataSource: dataSource))
    }
}

private struct FieldMenuModifier: ViewModifier {
    let field: Field
    let dataSource: DataSource
    @Environment(\.dataPaneEditor) private var editor

    func body(content: Content) -> some View {
        if let editor {
            content.contextMenu { FieldMenu(field: field, dataSource: dataSource, editor: editor) }
        } else {
            content
        }
    }
}

private struct ParameterMenuModifier: ViewModifier {
    let parameter: Parameter
    @Environment(\.dataPaneEditor) private var editor

    func body(content: Content) -> some View {
        if let editor {
            content.contextMenu { ParameterMenu(parameter: parameter, editor: editor) }
        } else {
            content
        }
    }
}

private struct DataPaneMenuModifier: ViewModifier {
    let dataSource: DataSource
    @Environment(\.dataPaneEditor) private var editor

    func body(content: Content) -> some View {
        if let editor {
            content.contextMenu { DataPaneMenu(dataSource: dataSource, editor: editor) }
        } else {
            content
        }
    }
}
