import DMCalc
import DMCore
import DMSession
import DMSpec
import SwiftUI

// The data pane's dialogs, as window sheets like the filter dialog: bins, group, set and
// parameter (port of src/ui/data-pane/*Dialog.tsx), plus Rename. Each draws a draft and nothing
// else; Create or Save runs the draft's command as one undo step, Cancel and Escape write nothing.
// The sheet is the system's, so it comes and goes with the system's motion; inside, nothing
// animates, everything follows the keyboard and the pointer.

/// The open dialog of the data pane, bound to the editor
struct DataPaneDialog: View {
    let editor: DataPaneEditor

    var body: some View {
        if let dialog = editor.dialog {
            FieldDialogContent(
                dialog: Binding(get: { editor.dialog ?? dialog }, set: { editor.dialog = $0 }),
                saveError: editor.saveError,
                save: { editor.commit() },
                cancel: { editor.cancel() })
        }
    }
}

/// One dialog, apart from the editor so a snapshot can draw any draft
struct FieldDialogContent: View {
    @Binding var dialog: FieldDialog
    var saveError: String?
    let save: () -> Void
    let cancel: () -> Void

    var body: some View {
        switch dialog {
        case .bin(let draft):
            BinDialogContent(draft: bound(draft, FieldDialog.bin), frame: frame(draft.problem))
        case .group(let draft):
            GroupDialogContent(draft: bound(draft, FieldDialog.group), frame: frame(draft.problem))
        case .set(let draft):
            SetDialogContent(draft: bound(draft, FieldDialog.set), frame: frame(draft.problem))
        case .parameter(let draft):
            ParameterDialogContent(
                draft: bound(draft, FieldDialog.parameter), frame: frame(draft.problem))
        case .rename(let draft):
            RenameDialogContent(
                draft: bound(draft, FieldDialog.rename), frame: frame(draft.problem))
        }
    }

    private func bound<Draft>(_ draft: Draft, _ wrap: @escaping (Draft) -> FieldDialog)
        -> Binding<Draft>
    {
        Binding(get: { draft }, set: { dialog = wrap($0) })
    }

    private func frame(_ problem: String?) -> DialogChrome {
        DialogChrome(
            problem: problem ?? saveError, isEditing: isEditing, save: save, cancel: cancel)
    }

    private var isEditing: Bool {
        switch dialog {
        case .bin(let draft): draft.editing != nil
        case .group(let draft): draft.editing != nil
        case .set(let draft): draft.editing != nil
        case .parameter(let draft): draft.editing != nil
        case .rename: true
        }
    }
}

/// What every dialog shares: the footer's problem line and its buttons
struct DialogChrome {
    var problem: String?
    var isEditing: Bool
    var save: () -> Void
    var cancel: () -> Void
}

/// Title, rows, and the footer: the first problem on the left, Cancel and Create / Save on the
/// right. Create stays disabled while there is a problem, so the line says why.
struct DialogFrame<Content: View>: View {
    let title: String
    let chrome: DialogChrome
    var width: CGFloat = 440
    var height: CGFloat = 300
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.ui(Tokens.FontSize.lg, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
                .truncationMode(.middle)
                .padding(.bottom, Tokens.space[6])
            VStack(alignment: .leading, spacing: Tokens.space[5]) { content }
            Spacer(minLength: Tokens.space[6])
            footer
        }
        .padding(Tokens.space[7])
        .frame(width: width, height: height, alignment: .topLeading)
        .background(Theme.panel)
        .font(.ui())
        .onExitCommand(perform: chrome.cancel)
    }

    private var footer: some View {
        HStack(alignment: .center, spacing: Tokens.space[4]) {
            if let problem = chrome.problem {
                Text(problem)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(2)
                    .accessibilityLabel("Can’t save yet: \(problem)")
            }
            Spacer(minLength: Tokens.space[4])
            Button("Cancel", role: .cancel, action: chrome.cancel)
                .keyboardShortcut(.cancelAction)
            Button(chrome.isEditing ? "Save" : "Create", action: chrome.save)
                .keyboardShortcut(.defaultAction)
                .disabled(chrome.problem != nil)
        }
    }
}

/// A label on the left, its control on the right, an optional hint under the control
struct FormRow<Content: View>: View {
    let label: String
    var hint: String?
    @ViewBuilder let content: Content

    static var labelWidth: CGFloat { 92 }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.space[5]) {
            Text(label)
                .foregroundStyle(Theme.ink2)
                .frame(width: Self.labelWidth, alignment: .trailing)
            VStack(alignment: .leading, spacing: Tokens.space[2]) {
                content
                if let hint {
                    Text(hint)
                        .font(.ui(Tokens.FontSize.sm))
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A number typed in, or a numeric parameter that supplies it
struct NumberEntryField: View {
    let label: String
    @Binding var entry: NumberEntry
    let parameters: [Parameter]

    var body: some View {
        HStack(spacing: Tokens.space[4]) {
            if case .fixed(let text) = entry {
                TextField(
                    label, text: Binding(get: { text }, set: { entry = .fixed($0) })
                )
                .labelsHidden()
                .monospacedDigit()
                .frame(width: 96)
            }
            if !parameters.isEmpty {
                Picker(
                    "\(label) from",
                    selection: Binding(
                        get: { source },
                        set: { picked in
                            if let picked {
                                entry = .parameter(picked)
                            } else if case .parameter = entry {
                                entry = .fixed("")
                            }
                        })
                ) {
                    Text("Fixed").tag(Id?.none)
                    ForEach(parameters, id: \.id) { parameter in
                        Text(parameter.name.string).tag(Id?.some(parameter.id))
                    }
                }
                .labelsHidden()
                .fixedSize()
            }
        }
    }

    private var source: Id? {
        if case .parameter(let id) = entry { return id }
        return nil
    }
}

// MARK: Bins

struct BinDialogContent: View {
    @Binding var draft: BinDraft
    let frame: DialogChrome

    var body: some View {
        DialogFrame(title: draft.title, chrome: frame, height: 250) {
            FormRow(label: "Name") {
                TextField("Name", text: $draft.name).labelsHidden()
            }
            FormRow(label: "Size", hint: hint) {
                if !draft.numeric.isEmpty {
                    Picker("Size from", selection: $draft.fromParameter) {
                        Text("Fixed").tag(false)
                        Text("Parameter").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .fixedSize()
                }
                if draft.fromParameter {
                    Picker("Size parameter", selection: $draft.parameterId) {
                        ForEach(draft.numeric, id: \.id) { parameter in
                            Text("\(parameter.name.string) (\(displayValue(parameter)))")
                                .tag(parameter.id)
                        }
                    }
                    .labelsHidden()
                    .fixedSize()
                } else {
                    TextField(
                        "Size",
                        text: Binding(get: { draft.shownSize }, set: { draft.sizeText = $0 })
                    )
                    .labelsHidden()
                    .monospacedDigit()
                    .frame(width: 120)
                }
            }
        }
    }

    private var hint: String? {
        if let range = draft.range {
            let suggestion = draft.suggested.map { ", suggested \(jsString($0))" } ?? ""
            return
                "\(formatValue(.number(range.min))) to \(formatValue(.number(range.max))) over \(range.count) values\(suggestion)"
        }
        switch draft.rangeStatus {
        case .loading: return "Reading the field’s range…"
        case .failed: return nil
        case .ready: return nil
        }
    }
}

// MARK: Members

/// A scrolling list of members with checkboxes, shared by the group and set dialogs
struct MemberChecklist: View {
    let members: MemberList
    let isChecked: (Scalar) -> Bool
    var tag: (Scalar) -> String? = { _ in nil }
    let toggle: (Scalar) -> Void

    var body: some View {
        Group {
            switch members.status {
            case .loading:
                note("Reading members…")
            case .failed(let message):
                note("Couldn’t read the members. \(message)")
            case .ready:
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(members.values.enumerated()), id: \.offset) { _, value in
                            row(value)
                        }
                        if members.truncated {
                            Text("Showing the first \(members.values.count)")
                                .font(.ui(Tokens.FontSize.sm))
                                .foregroundStyle(Theme.ink3)
                                .padding(Tokens.space[3])
                        }
                    }
                    .padding(.vertical, Tokens.space[2])
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(Theme.canvas)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .strokeBorder(Theme.rule, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Members")
    }

    private func row(_ value: Scalar) -> some View {
        HStack(spacing: Tokens.space[3]) {
            Toggle(
                isOn: Binding(get: { isChecked(value) }, set: { _ in toggle(value) })
            ) {
                Text(memberText(value))
                    .foregroundStyle(value == .null ? Theme.ink3 : Theme.ink1)
                    .italic(value == .null)
                    .lineLimit(1)
            }
            .toggleStyle(.checkbox)
            Spacer(minLength: Tokens.space[3])
            if let tag = tag(value) {
                Text(tag)
                    .font(.ui(Tokens.FontSize.xs, weight: .medium))
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(1)
                    .padding(.horizontal, Tokens.space[3])
                    .padding(.vertical, 1)
                    .background(Capsule().fill(Theme.sunken))
            }
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: 22)
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.ui(Tokens.FontSize.sm))
            .foregroundStyle(Theme.ink3)
            .padding(Tokens.space[4])
    }
}

// MARK: Groups

struct GroupDialogContent: View {
    @Binding var draft: GroupDraft
    let frame: DialogChrome

    var body: some View {
        DialogFrame(title: draft.title, chrome: frame, width: 600, height: 440) {
            FormRow(label: "Name") {
                TextField("Name", text: $draft.name).labelsHidden()
            }
            HStack(alignment: .top, spacing: Tokens.space[6]) {
                VStack(alignment: .leading, spacing: Tokens.space[3]) {
                    CapsLabel("Members")
                    MemberChecklist(
                        members: draft.members, isChecked: draft.isPicked,
                        tag: draft.groupLabel(of:), toggle: { draft.toggle($0) })
                    HStack(spacing: Tokens.space[3]) {
                        TextField("Label for the picked members", text: $draft.label)
                            .labelsHidden()
                            .onSubmit { draft.groupPicked() }
                        Button("Group") { draft.groupPicked() }
                            .disabled(draft.picked.isEmpty)
                    }
                }
                VStack(alignment: .leading, spacing: Tokens.space[3]) {
                    CapsLabel("Groups")
                    groupList
                    Toggle(
                        "Put every other member in “\(otherGroupLabel.string)”",
                        isOn: $draft.includeOther
                    )
                    .toggleStyle(.checkbox)
                }
            }
            .frame(maxHeight: .infinity)
        }
    }

    @ViewBuilder private var groupList: some View {
        if draft.groups.isEmpty {
            Text("Tick members on the left and press Group.")
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink3)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.space[4]) {
                    ForEach(draft.groups, id: \.label) { group in
                        HStack(alignment: .firstTextBaseline, spacing: Tokens.space[3]) {
                            VStack(alignment: .leading, spacing: Tokens.space[1]) {
                                Text(group.label.string)
                                    .font(.ui(Tokens.FontSize.md, weight: .medium))
                                    .foregroundStyle(Theme.ink1)
                                Text(group.members.map(memberText).joined(separator: ", "))
                                    .font(.ui(Tokens.FontSize.sm))
                                    .foregroundStyle(Theme.ink3)
                                    .lineLimit(2)
                            }
                            Spacer(minLength: 0)
                            Button {
                                draft.ungroup(group.label)
                            } label: {
                                Image(systemName: "xmark").font(
                                    .system(size: 10, weight: .semibold))
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Ungroup \(group.label.string)")
                        }
                    }
                }
                .padding(Tokens.space[2])
            }
            .frame(maxHeight: .infinity)
        }
    }
}

// MARK: Sets

struct SetDialogContent: View {
    @Binding var draft: SetDraft
    let frame: DialogChrome

    var body: some View {
        DialogFrame(title: draft.title, chrome: frame, width: 520, height: 440) {
            FormRow(label: "Name") {
                TextField("Name", text: $draft.name).labelsHidden()
            }
            if draft.mode != .combined {
                Picker("Set by", selection: $draft.mode) {
                    ForEach(SetDraft.Mode.tabs, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityLabel("Set by")
            }
            switch draft.mode {
            case .fixed:
                MemberChecklist(
                    members: draft.members, isChecked: draft.isPicked,
                    toggle: { draft.toggle($0) })
            case .condition, .topN:
                if draft.mode == .topN {
                    FormRow(label: "Keep") {
                        HStack(spacing: Tokens.space[4]) {
                            Picker("Top or bottom", selection: $draft.direction) {
                                Text("Top").tag(TopDirection.top)
                                Text("Bottom").tag(TopDirection.bottom)
                            }
                            .labelsHidden()
                            .fixedSize()
                            NumberEntryField(label: "N", entry: $draft.n, parameters: draft.numeric)
                        }
                    }
                }
                FormRow(label: "By") {
                    HStack(spacing: Tokens.space[4]) {
                        Picker("Aggregation", selection: $draft.aggregation) {
                            ForEach(SetDraft.aggregations, id: \.self) {
                                Text(aggregationLabel($0).name).tag($0)
                            }
                        }
                        .labelsHidden()
                        .fixedSize()
                        Picker("Field", selection: $draft.by) {
                            ForEach(draft.measures, id: \.id) { Text($0.name.string).tag($0.id) }
                        }
                        .labelsHidden()
                        .fixedSize()
                    }
                }
                if draft.mode == .condition {
                    FormRow(label: "Is") {
                        HStack(spacing: Tokens.space[4]) {
                            Picker("Comparison", selection: $draft.op) {
                                ForEach(SetDraft.comparisons, id: \.self) {
                                    Text($0.rawValue).tag($0)
                                }
                            }
                            .labelsHidden()
                            .fixedSize()
                            NumberEntryField(
                                label: "Value", entry: $draft.threshold,
                                parameters: draft.numeric)
                        }
                    }
                }
            case .combined:
                FormRow(label: "Left set") { setPicker("Left set", $draft.leftId) }
                FormRow(label: "Right set") { setPicker("Right set", $draft.rightId) }
                FormRow(label: "Keep") {
                    Picker("Combine", selection: $draft.combineOp) {
                        ForEach(SetCombination.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.radioGroup)
                    .labelsHidden()
                }
            }
        }
    }

    private func setPicker(_ label: String, _ selection: Binding<Id>) -> some View {
        Picker(label, selection: selection) {
            Text("Pick a set").tag(Id(""))
            ForEach(draft.setsOnField, id: \.base.id) {
                Text($0.base.name.string).tag($0.base.id)
            }
        }
        .labelsHidden()
        .fixedSize()
    }
}

// MARK: Parameters

struct ParameterDialogContent: View {
    @Binding var draft: ParameterDraft
    let frame: DialogChrome

    var body: some View {
        DialogFrame(title: draft.title, chrome: frame, width: 460, height: 380) {
            FormRow(label: "Name", hint: "Calcs read it as [Parameters].[Name]") {
                TextField("Name", text: $draft.name).labelsHidden()
            }
            FormRow(label: "Data type") {
                Picker("Data type", selection: $draft.dataType) {
                    ForEach(ParameterDraft.dataTypes, id: \.0) { Text($0.1).tag($0.0) }
                }
                .labelsHidden()
                .fixedSize()
            }
            FormRow(label: "Allowed") {
                Picker(
                    "Allowed values",
                    selection: Binding(get: { draft.shownKind }, set: { draft.kind = $0 })
                ) {
                    ForEach(ParameterDraft.AllowedKind.allCases, id: \.self) { kind in
                        Text(kind.label).tag(kind)
                            .selectionDisabled(kind == .range && !draft.rangeAllowed)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
            }
            switch draft.shownKind {
            case .range:
                FormRow(label: "Range") {
                    HStack(spacing: Tokens.space[3]) {
                        bound("Minimum", $draft.minText)
                        Text("to").foregroundStyle(Theme.ink3)
                        bound("Maximum", $draft.maxText)
                        if draft.isNumeric {
                            Text("step").foregroundStyle(Theme.ink3)
                            bound("Step", $draft.stepText)
                        }
                    }
                }
            case .list:
                FormRow(label: "Values", hint: "One per line. Add “= Name” to show a name.") {
                    TextEditor(text: $draft.listLines)
                        .font(.ui())
                        .scrollContentBackground(.hidden)
                        .padding(Tokens.space[2])
                        .frame(height: 64)
                        .background(
                            RoundedRectangle(
                                cornerRadius: Tokens.Radius.control, style: .continuous
                            )
                            .fill(Theme.canvas)
                        )
                        .overlay(
                            RoundedRectangle(
                                cornerRadius: Tokens.Radius.control, style: .continuous
                            )
                            .strokeBorder(Theme.ruleStrong, lineWidth: 1)
                        )
                        .accessibilityLabel("Values")
                }
            case .all:
                EmptyView()
            }
            FormRow(label: "Current value") {
                TextField("Current value", text: $draft.valueText).labelsHidden()
            }
        }
    }

    private func bound(_ label: String, _ text: Binding<String>) -> some View {
        TextField(label, text: text)
            .labelsHidden()
            .monospacedDigit()
            .frame(width: draft.isNumeric ? 64 : 96)
            .accessibilityLabel(label)
    }
}

// MARK: Rename

struct RenameDialogContent: View {
    @Binding var draft: RenameDraft
    let frame: DialogChrome

    var body: some View {
        DialogFrame(title: "Rename \(draft.field.name.string)", chrome: frame, height: 160) {
            FormRow(label: "Name") {
                TextField("Name", text: $draft.name).labelsHidden()
                    .onSubmit { if draft.problem == nil { frame.save() } }
            }
        }
    }
}
