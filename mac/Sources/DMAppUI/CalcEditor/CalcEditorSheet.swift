import DMCalc
import SwiftUI

// The calculated field sheet (port of CalcEditorDialog): a name, the formula with colours,
// completion and inline errors, the calcs that depend on this one, and Create or Save. Saving runs
// one edit on the session, so it is one undo step and the field appears in the data pane.
//
// It is a system sheet, so the system draws its chrome and its slide. Inside, nothing animates:
// the errors, the status line and the list all follow the keyboard. ⌘↩ saves, Escape closes the
// list first and the sheet second.

public struct CalcEditorSheet: View {
    @Bindable var model: CalcEditorModel
    @FocusState private var nameFocused: Bool

    static let size = CGSize(width: 580, height: 460)
    private static let labelWidth: CGFloat = 64

    public init(model: CalcEditorModel) {
        self.model = model
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(model.title)
                .font(.ui(Tokens.FontSize.md, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .padding(.horizontal, 20)
                .padding(.top, 18)
                .padding(.bottom, 14)

            VStack(alignment: .leading, spacing: 10) {
                nameRow
                formulaRow
                    .zIndex(1)
                notes
            }
            .padding(.horizontal, 20)

            Spacer(minLength: 12)
            Rectangle().fill(Theme.rule).frame(height: 1)
            footer
        }
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .background(Color(nsColor: .windowBackgroundColor))
        .onExitCommand { model.cancel() }
        .onAppear {
            if model.initialFocus == .name { nameFocused = true }
        }
        .transaction { $0.disablesAnimations = true }
    }

    // MARK: Rows

    private var nameRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                label("Name")
                TextField("Name", text: $model.name)
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .font(.ui())
                    .focused($nameFocused)
                    .onSubmit { model.save() }
            }
            // An empty name is the hint in the status line's place, not an error in red
            if let problem = model.nameError, !isBlank(model.name) {
                message(problem, color: Theme.statusCritical)
                    .padding(.leading, Self.labelWidth + 12)
            }
        }
    }

    private var formulaRow: some View {
        HStack(alignment: .top, spacing: 12) {
            label("Formula").padding(.top, 7)
            FormulaEditor(model: model)
                .frame(height: 148)
                .background(Theme.canvas)
                .clipShape(.rect(cornerRadius: Tokens.Radius.control))
                .overlay {
                    RoundedRectangle(cornerRadius: Tokens.Radius.control)
                        .strokeBorder(
                            model.isFormulaFocused ? Theme.focusRing : Theme.ruleStrong,
                            lineWidth: model.isFormulaFocused ? 2 : 1)
                }
                .overlay(alignment: .topLeading) {
                    CompletionListView(model: model)
                        .offset(x: model.completionAnchor.x, y: model.completionAnchor.y)
                }
        }
    }

    /// Errors, the calcs this one feeds, and a refused save, under the formula
    private var notes: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !model.errors.isEmpty {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(model.errors.enumerated()), id: \.offset) { _, error in
                            ErrorRow(error: error, formula: model.formula) { model.show(error) }
                        }
                    }
                }
                .scrollIndicators(.automatic)
                .frame(maxHeight: 66)
                .fixedSize(horizontal: false, vertical: true)
            }
            if !model.dependents.isEmpty {
                DependentsNote(dependents: model.dependents)
            }
            if let saveError = model.saveError {
                message(saveError, color: Theme.statusCritical)
            }
        }
        .padding(.leading, Self.labelWidth + 12)
    }

    private var footer: some View {
        HStack(spacing: 10) {
            StatusLine(status: model.status)
            Spacer(minLength: 12)
            Button("Cancel") { model.cancel() }
                .controlSize(.large)
            Button(model.isEditing ? "Save" : "Create") { model.save() }
                .keyboardShortcut(.return, modifiers: .command)
                .buttonStyle(.borderedProminent)
                .tint(Theme.accentStrong)
                .controlSize(.large)
                .disabled(!model.canSave)
                .help("Save (⌘↩)")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
    }

    // MARK: Pieces

    private func label(_ text: String) -> some View {
        Text(text)
            .font(.ui())
            .foregroundStyle(Theme.ink2)
            .frame(width: Self.labelWidth, alignment: .trailing)
    }

    private func message(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.ui(Tokens.FontSize.sm))
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// One error: a dot, the message, and where it is. A click selects its span in the formula.
private struct ErrorRow: View {
    let error: CalcDiagnostic
    let formula: String
    let select: () -> Void

    var body: some View {
        let at = lineAndColumn(formula, at: error.from)
        Button(action: select) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle()
                    .fill(Theme.statusCritical)
                    .frame(width: 6, height: 6)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                Text(error.message)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink1)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text("\(at.line):\(at.column)")
                    .font(.code(Tokens.FontSize.xs))
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.vertical, 2)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(error.message), line \(at.line), column \(at.column)")
        .accessibilityHint("Selects the problem in the formula")
    }
}

/// "Used by Profit Ratio and Margin, which update when you save", or which of them would break
private struct DependentsNote: View {
    let dependents: [DependentCheck]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            let working = dependents.filter { $0.problem == nil }.map(\.name)
            if !working.isEmpty {
                row(
                    symbol: "arrow.triangle.branch", color: Theme.ink3,
                    text: "Used by \(listed(working)), checked again when you save.")
            }
            ForEach(dependents.filter { $0.problem != nil }, id: \.id) { dependent in
                row(
                    symbol: "exclamationmark.triangle.fill", color: Theme.statusSerious,
                    text: "\(dependent.name) would stop working: \(dependent.problem ?? "")")
            }
        }
    }

    private func row(symbol: String, color: Color, text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(color)
            Text(text)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func listed(_ names: [String]) -> String {
        ListFormatter.localizedString(byJoining: names)
    }
}

/// The footer's verdict: "Valid · aggregate float measure"
private struct StatusLine: View {
    let status: CalcEditorModel.Status

    var body: some View {
        HStack(spacing: 5) {
            if status.tone == .good {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.statusGood)
            }
            Text(status.text)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(color)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .accessibilityElement(children: .combine)
    }

    private var color: Color {
        switch status.tone {
        case .good: Theme.ink2
        case .error: Theme.statusCritical
        case .idle: Theme.ink3
        }
    }
}
