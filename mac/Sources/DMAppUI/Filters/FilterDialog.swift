import DMCompiler
import DMCore
import DMSession
import DMSpec
import SwiftUI

// The filter dialog, as a window sheet: one tab per way of filtering (General, Wildcard,
// Condition, Top, Relative Dates, Range, Special), like Tableau's. A measure just dropped on
// Filters first asks how to filter it: "All values" or an aggregation. OK writes the draft of
// the tab on screen, the stage and the aggregation as one undo step; Cancel and Escape write
// nothing. The sheet is the system's, so it comes and goes with the system's motion.

struct FilterDialog: View {
    let editor: FilterEditor

    var body: some View {
        if let dialog = editor.dialog {
            FilterDialogContent(
                draft: Binding(
                    get: { editor.dialog?.draft ?? dialog.draft },
                    set: { editor.dialog?.draft = $0 }),
                domain: editor.loader("dialog"),
                ok: { editor.commitDialog() },
                cancel: { editor.cancelDialog() }
            )
            .task(id: editor.dialogRequest) {
                editor.loader("dialog").load(editor.dialogRequest, session: editor.session)
            }
        }
    }
}

/// The dialog's content, apart from the editor so a snapshot can draw any draft
struct FilterDialogContent: View {
    @Binding var draft: FilterDraft
    let domain: DomainLoader
    let ok: () -> Void
    let cancel: () -> Void

    static let width: CGFloat = 460

    private var title: String { filterTitle(draft.shape, draft.dataSource) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Filter \(title)")
                .font(.ui(Tokens.FontSize.lg, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .padding(.bottom, Tokens.space[5])
            switch draft.step {
            case .measure: measureStep
            case .condition: conditionStep
            }
            Spacer(minLength: Tokens.space[6])
            footer
        }
        .padding(Tokens.space[7])
        .frame(width: Self.width, height: 520, alignment: .topLeading)
        .background(Theme.panel)
        .font(.ui())
    }

    // MARK: How to filter a measure

    private var measureStep: some View {
        let name = draft.field?.name.string ?? draft.original.field.string
        return VStack(alignment: .leading, spacing: Tokens.space[4]) {
            Text("How do you want to filter on \(name)?")
                .foregroundStyle(Theme.ink2)
            List(
                MeasureChoice.all, id: \.self,
                selection: Binding(
                    get: { draft.measure },
                    set: { choice in if let choice { draft.chooseMeasure(choice) } })
            ) { choice in
                Text(choice.label)
                    .padding(.vertical, 1)
                    .accessibilityHint(
                        choice == .allValues ? "Filter each row" : "Filter the aggregate")
            }
            .listStyle(.bordered)
            .alternatingRowBackgrounds()
            .frame(height: 326)
            .accessibilityLabel("Aggregation")
        }
    }

    // MARK: The tabs

    private var conditionStep: some View {
        VStack(alignment: .leading, spacing: Tokens.space[6]) {
            if draft.tabs.count > 1 {
                Picker("Filter by", selection: $draft.tab) {
                    ForEach(draft.tabs, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityLabel("Filter by")
            }
            FilterControl(
                filter: draft.shape, condition: draft.condition, dataSource: draft.dataSource,
                domain: domain.domain, isLoading: domain.isLoading
            ) { condition, _ in
                // A draft: nothing is written until OK, so typing needs no merging
                withoutAnimation { draft.condition = condition }
            }
            .id(draft.tab)
            Text(
                "Keeps: \(describeCondition(draft.condition, draft.dataSource, date: draft.original.date))"
            )
            .font(.ui(Tokens.FontSize.sm))
            .foregroundStyle(Theme.ink3)
            .lineLimit(2)
        }
    }

    // MARK: Buttons

    private var footer: some View {
        HStack(spacing: Tokens.space[4]) {
            if draft.step == .condition && draft.canContext {
                Toggle("Add to Context", isOn: $draft.inContext)
                    .help(
                        "Run this filter before the others, so Top N and the cards see what it keeps"
                    )
            }
            Spacer()
            Button("Cancel", role: .cancel, action: cancel)
                .keyboardShortcut(.cancelAction)
            if draft.step == .measure {
                Button("Next") { withoutAnimation { draft.next() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(draft.measure == nil)
            } else {
                Button("OK", action: ok)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!draft.isComplete)
            }
        }
    }
}
