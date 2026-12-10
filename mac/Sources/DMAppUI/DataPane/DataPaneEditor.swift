import DMCalc
import DMCompiler
import DMCore
import DMSession
import DMSpec
import Foundation
import Observation
import SwiftUI

/// A dialog of the data pane, with its draft
public enum FieldDialog: Hashable, Sendable, Identifiable {
    case bin(BinDraft)
    case group(GroupDraft)
    case set(SetDraft)
    case parameter(ParameterDraft)
    case rename(RenameDraft)

    public var id: String {
        switch self {
        case .bin(let draft): "bin:\(draft.of.id.string):\(draft.editing?.base.id.string ?? "")"
        case .group(let draft):
            "group:\(draft.of.id.string):\(draft.editing?.base.id.string ?? "")"
        case .set(let draft): "set:\(draft.of.id.string):\(draft.editing?.base.id.string ?? "")"
        case .parameter(let draft): "parameter:\(draft.editing?.id.string ?? "")"
        case .rename(let draft): "rename:\(draft.field.id.string)"
        }
    }

    var command: Command? {
        switch self {
        case .bin(let draft): draft.command
        case .group(let draft): draft.command
        case .set(let draft): draft.command
        case .parameter(let draft): draft.command
        case .rename(let draft): draft.command
        }
    }
}

/// Rename a field. Formulas that name it follow along, like the calc editor's rename.
public struct RenameDraft: Hashable, Sendable {
    public let dataSource: DataSource
    public let field: Field
    public var name: String

    public init(dataSource: DataSource, field: Field) {
        self.dataSource = dataSource
        self.field = field
        name = field.name.string
    }

    public var problem: String? {
        fieldNameError(dataSource, name, exceptId: field.id)
    }

    public var command: Command? {
        guard problem == nil else { return nil }
        let (dataSourceId, fieldId, name) = (dataSource.id, field.id, name)
        return Command(CalcEdits.renameLabel(field.name.string)) { workbook in
            try CalcEdits.rename(workbook, dataSourceId, fieldId, name)
        }
    }
}

/// The data pane's dialogs and actions of one window (port of DialogHost, FieldActions and the
/// commands in src/ui/data-pane): which dialog is open and its draft, the calc editor, and the
/// commands the field menu, the parameter controls and the drill toggle run. Views only draw this
/// and call it, so a test drives the same calls without a window.
@Observable
public final class DataPaneEditor {
    @ObservationIgnored public let session: any ShellSession

    /// The dialog on screen, if any
    public var dialog: FieldDialog?
    /// Why the last Save was refused
    public private(set) var saveError: String?
    /// The calculated field sheet, when it is open
    public var calcEditor: CalcEditorModel?

    @ObservationIgnored private var loading: Task<Void, Never>?

    public init(session: any ShellSession) {
        self.session = session
    }

    private var workbook: Workbook { session.workbook }

    private func context(_ fieldId: Id, in dataSourceId: Id) -> (DataSource, Field)? {
        guard let dataSource = findDataSource(workbook, dataSourceId),
            let field = findField(dataSource, fieldId)
        else { return nil }
        return (dataSource, field)
    }

    // MARK: Opening dialogs

    public func createBins(of fieldId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(fieldId, in: dataSourceId), canBin(field) else {
            return
        }
        show(.bin(BinDraft(dataSource: dataSource, of: field, parameters: workbook.parameters)))
    }

    public func createGroup(of fieldId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(fieldId, in: dataSourceId), canGroup(field) else {
            return
        }
        show(.group(GroupDraft(dataSource: dataSource, of: field)))
    }

    public func createSet(of fieldId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(fieldId, in: dataSourceId), canMakeSet(field) else {
            return
        }
        show(.set(SetDraft(dataSource: dataSource, of: field, parameters: workbook.parameters)))
    }

    /// "Create Combined Set…" from a set's menu: the set goes on the left
    public func combine(_ setId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(setId, in: dataSourceId),
            case .set(let set) = field,
            let of = findField(dataSource, set.of)
        else { return }
        show(
            .set(
                SetDraft(
                    dataSource: dataSource, of: of, combineWith: set,
                    parameters: workbook.parameters)))
    }

    /// Edit… on a bin, group or set opens its dialog; on a calc, the calc editor
    public func edit(_ fieldId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(fieldId, in: dataSourceId) else { return }
        let of = field.of.flatMap { findField(dataSource, $0) }
        switch field {
        case .bin(let bin):
            guard let of else { return }
            show(
                .bin(
                    BinDraft(
                        dataSource: dataSource, of: of, editing: bin,
                        parameters: workbook.parameters)))
        case .group(let group):
            guard let of else { return }
            show(.group(GroupDraft(dataSource: dataSource, of: of, editing: group)))
        case .set(let set):
            guard let of else { return }
            show(
                .set(
                    SetDraft(
                        dataSource: dataSource, of: of, editing: set,
                        parameters: workbook.parameters)))
        case .calc:
            openCalcEditor(dataSourceId: dataSourceId, fieldId: fieldId)
        case .column:
            break
        }
    }

    public func rename(_ fieldId: Id, in dataSourceId: Id) {
        guard let (dataSource, field) = context(fieldId, in: dataSourceId) else { return }
        show(.rename(RenameDraft(dataSource: dataSource, field: field)))
    }

    public func createParameter() {
        show(.parameter(ParameterDraft(parameters: workbook.parameters)))
    }

    public func editParameter(_ parameterId: Id) {
        guard let parameter = findParameter(workbook.parameters, parameterId) else { return }
        show(.parameter(ParameterDraft(parameters: workbook.parameters, editing: parameter)))
    }

    private func show(_ dialog: FieldDialog) {
        saveError = nil
        self.dialog = dialog
        loadData()
    }

    // MARK: Save and Cancel

    /// Save or Create: the draft's command as one undo step. False when there is a problem or the
    /// session refused it; the dialog then stays open with the reason.
    @discardableResult
    public func commit() -> Bool {
        guard let dialog, let command = dialog.command else { return false }
        if let refusal = refusal(command) {
            saveError = refusal
            return false
        }
        guard session.dispatch(command).isDone else {
            saveError = "The change could not be made."
            return false
        }
        close()
        return true
    }

    public func cancel() { close() }

    private func close() {
        loading?.cancel()
        loading = nil
        dialog = nil
        saveError = nil
    }

    /// Undo can take away the field a dialog edits: the dialog goes with it
    public func workbookChanged() {
        guard let dialog else { return }
        let gone: Bool =
            switch dialog {
            case .bin(let draft): editedFieldGone(draft.dataSource.id, draft.editing?.base.id)
            case .group(let draft): editedFieldGone(draft.dataSource.id, draft.editing?.base.id)
            case .set(let draft): editedFieldGone(draft.dataSource.id, draft.editing?.base.id)
            case .rename(let draft): editedFieldGone(draft.dataSource.id, draft.field.id)
            case .parameter(let draft):
                draft.editing.map { findParameter(workbook.parameters, $0.id) == nil } ?? false
            }
        if gone { close() }
    }

    private func editedFieldGone(_ dataSourceId: Id, _ fieldId: Id?) -> Bool {
        guard let fieldId else { return false }
        return context(fieldId, in: dataSourceId) == nil
    }

    /// Why a command would be refused, tried on the current workbook so the helper's own message
    /// shows
    private func refusal(_ command: Command) -> String? {
        do {
            _ = try command.apply(workbook)
            return nil
        } catch let error as SpecError {
            return error.message
        } catch {
            return "\(error)"
        }
    }

    /// Runs a command, giving back why it was refused, if it was
    @discardableResult
    func run(_ command: Command) -> String? {
        if let refusal = refusal(command) { return refusal }
        return session.dispatch(command).isDone ? nil : "The change could not be made."
    }

    // MARK: Field actions

    @discardableResult
    public func delete(_ fieldId: Id, in dataSourceId: Id) -> String? {
        guard let (_, field) = context(fieldId, in: dataSourceId) else { return nil }
        if case .calc = field {
            return run(
                Command(CalcEdits.deleteLabel(field.name.string)) { workbook in
                    try CalcEdits.delete(workbook, dataSourceId, fieldId)
                })
        }
        return run(deleteFieldCommand(dataSourceId: dataSourceId, field: field))
    }

    /// A field dropped onto another one: a new hierarchy, or one level more
    @discardableResult
    public func dropOnField(_ dragged: Id, onto target: Id, in dataSourceId: Id) -> String? {
        guard let (_, draggedField) = context(dragged, in: dataSourceId),
            let (_, targetField) = context(target, in: dataSourceId), dragged != target
        else { return nil }
        return run(
            hierarchyDropCommand(
                dataSourceId: dataSourceId, dragged: draggedField, target: targetField))
    }

    @discardableResult
    public func removeFromHierarchy(_ fieldId: Id, in dataSourceId: Id) -> String? {
        guard let (_, field) = context(fieldId, in: dataSourceId) else { return nil }
        return run(removeFromHierarchyCommand(dataSourceId: dataSourceId, field: field))
    }

    // MARK: Parameter controls

    /// A control's new value: snapped onto what the parameter allows, then written as one undo
    /// step. False when the value isn't allowed.
    @discardableResult
    public func setParameterValue(_ parameterId: Id, _ value: Scalar) -> Bool {
        guard let parameter = findParameter(workbook.parameters, parameterId),
            case .success(let allowed) = allowedValue(parameter, value)
        else { return false }
        return session.dispatch(parameterValueCommand(parameter, allowed)).isDone
    }

    // MARK: Drill

    /// The + / − of a pill on the sheet on screen, as one undo step
    @discardableResult
    public func drill(pillId: Id, title: String) -> Bool {
        guard let sheetId = session.activeSheetId,
            let (_, command) = drillCommand(
                workbook, sheetId: sheetId, pillId: pillId, title: title)
        else { return false }
        return session.dispatch(command).isDone
    }

    // MARK: Calculated fields

    /// The calc editor can be opened: the session can run its edits
    public var canEditCalcs: Bool { session is any CalcEditorHost }

    /// New (no `fieldId`) or Edit Calculation. SQL-level problems show in the editor before Save.
    public func openCalcEditor(dataSourceId: Id, fieldId: Id? = nil) {
        guard let host = session as? any CalcEditorHost,
            let dataSource = findDataSource(workbook, dataSourceId)
        else { return }
        let parameters = workbook.parameters
        let model = CalcEditorModel(
            host: host, dataSourceId: dataSourceId, fieldId: fieldId,
            compile: { formula in
                calcCompileDiagnostics(
                    formula, dataSource: dataSource, parameters: parameters, fieldId: fieldId)
            })
        model?.onClose = { [weak self] in self?.calcEditor = nil }
        calcEditor = model
    }

    // MARK: What the dialogs read

    /// A sheet on this data source to ask the domain through: the one on screen if it fits
    private func probeSheet(_ dataSourceId: Id) -> Id? {
        if let active = session.activeSheet, active.dataSourceId == dataSourceId {
            return active.id
        }
        return workbook.sheets.first { $0.dataSourceId == dataSourceId }?.id
    }

    /// Starts reading the members or the range the open dialog shows. With no engine (a fake
    /// session) nothing is read and the dialog keeps what it was given.
    public func loadData() {
        loading?.cancel()
        loading = nil
        guard let dialog, let session = session as? any FilterSession else { return }
        let dialogId = dialog.id
        let (dataSourceId, fieldId, wantsRange): (Id, Id, Bool)
        switch dialog {
        case .bin(let draft):
            (dataSourceId, fieldId, wantsRange) = (draft.dataSource.id, draft.of.id, true)
        case .group(let draft):
            (dataSourceId, fieldId, wantsRange) = (draft.dataSource.id, draft.of.id, false)
        case .set(let draft):
            (dataSourceId, fieldId, wantsRange) = (draft.dataSource.id, draft.of.id, false)
        case .parameter, .rename: return
        }
        guard let sheetId = probeSheet(dataSourceId) else {
            apply(
                .failed("Open a sheet on this data source to read its values"), range: nil,
                to: dialogId)
            return
        }
        let membersProbe = Filter(
            id: "$members", field: fieldId, stage: .dimension,
            condition: .list(ListCondition(values: [], exclude: true)))
        let rangeProbe = Filter(
            id: "$range", field: fieldId, stage: .dimension,
            condition: .range(RangeCondition(includeNull: true)))
        loading = Task { [weak self] in
            let members = await session.filterDomain(
                for: membersProbe, sheetId: sheetId, need: .members, relevance: .all)
            var range: FieldRange?
            if wantsRange {
                let bounds = await session.filterDomain(
                    for: rangeProbe, sheetId: sheetId, need: .range, relevance: .all)
                if case .number(let low)? = bounds.min, case .number(let high)? = bounds.max {
                    // The domain query gives distinct members, so the count is of those
                    range = FieldRange(
                        min: low, max: high,
                        count: members.truncated ? maxDomainMembers : members.members.count)
                }
            }
            guard !Task.isCancelled, let self else { return }
            let list: MemberList
            switch members.status {
            case .ready:
                list = MemberList(
                    status: .ready, values: members.members, truncated: members.truncated)
            case .failed(let message): list = MemberList(status: .failed(message))
            case .none: list = MemberList(status: .failed("This field can’t be read"))
            }
            self.apply(list, range: range, to: dialogId)
        }
    }

    private func apply(_ status: MemberList.Status, range: FieldRange?, to dialogId: String) {
        apply(MemberList(status: status), range: range, to: dialogId)
    }

    private func apply(_ members: MemberList, range: FieldRange?, to dialogId: String) {
        guard let dialog, dialog.id == dialogId else { return }
        switch dialog {
        case .bin(var draft):
            draft.range = range
            draft.rangeStatus =
                range == nil && members.status == .ready ? .failed("No range") : members.status
            self.dialog = .bin(draft)
        case .group(var draft):
            draft.members = members
            self.dialog = .group(draft)
        case .set(var draft):
            draft.members = members
            self.dialog = .set(draft)
        case .parameter, .rename:
            break
        }
    }

    /// Waits for the values on their way
    public func settled() async {
        await loading?.value
    }
}

extension EnvironmentValues {
    @Entry public var dataPaneEditor: DataPaneEditor?
}

extension View {
    /// The data pane's dialogs and the calc editor, as window sheets, and the editor in the
    /// environment for the field menus, the parameter cards and the drill toggles
    func dataPaneSheets(_ editor: DataPaneEditor) -> some View {
        modifier(DataPaneSheets(editor: editor))
    }
}

private struct DataPaneSheets: ViewModifier {
    @Bindable var editor: DataPaneEditor

    func body(content: Content) -> some View {
        content
            .environment(\.dataPaneEditor, editor)
            .background {
                Color.clear
                    .sheet(
                        item: Binding(
                            get: { editor.dialog },
                            set: { if $0 == nil, editor.dialog != nil { editor.cancel() } })
                    ) { _ in DataPaneDialog(editor: editor) }
            }
            .background {
                Color.clear
                    .sheet(
                        isPresented: Binding(
                            get: { editor.calcEditor != nil },
                            set: { if !$0 { editor.calcEditor = nil } })
                    ) {
                        if let model = editor.calcEditor { CalcEditorSheet(model: model) }
                    }
            }
            .onChange(of: editor.session.workbook) { editor.workbookChanged() }
    }
}
