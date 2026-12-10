import DMCompiler
import DMCore
import DMSession
import DMSpec
import SwiftUI

// Quick filter cards: one per filter, to the right of the sheet, that change the view as you
// click, drag or type (port of src/ui/filters/QuickFilters.tsx). Lists get a checkbox list,
// ranges a slider, dates the relative date control or a date slider, wildcards a text field;
// the rest (Top N, conditions, formulas) say what they keep and open the dialog to change it.

/// The column of cards, as wide as the cards column on the left
struct QuickFilterColumn: View {
    let editor: FilterEditor
    let sheet: Sheet
    let dataSource: DataSource

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(sheet.filters, id: \.id) { filter in
                    QuickFilterCard(editor: editor, filter: filter, dataSource: dataSource)
                        // A card comes in where its filter was added; Reduce Motion fades only
                        .transition(
                            reduceMotion
                                ? .opacity : .opacity.combined(with: .offset(y: -Tokens.space[3])))
                    Rule()
                }
            }
            .animation(.easeOutToken(Tokens.Duration.base), value: sheet.filters.map(\.id))
        }
        .frame(width: Tokens.Layout.cardsWidth)
        .background(Theme.panel)
        .overlay(alignment: .leading) { Rule(vertical: true) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Quick filters")
    }
}

/// Which controls a card draws itself; the rest open the dialog
private func isQuick(_ condition: FilterCondition) -> Bool {
    switch condition {
    case .list, .range, .wildcard, .relativeDate: true
    default: false
    }
}

struct QuickFilterCard: View {
    let editor: FilterEditor
    let filter: Filter
    let dataSource: DataSource

    private var key: String { "card:\(filter.id.string)" }

    var body: some View {
        let title = filterTitle(filter, dataSource)
        let loader = editor.loader(key)
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            HStack(spacing: Tokens.space[3]) {
                Text(title)
                    .font(.ui(Tokens.FontSize.sm, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if filter.stage == .context {
                    Text("Context")
                        .font(.ui(Tokens.FontSize.xs, weight: .medium))
                        .foregroundStyle(Theme.ink2)
                        .padding(.horizontal, Tokens.space[2])
                        .background(Capsule().fill(Theme.sunken))
                }
                Spacer(minLength: 0)
                QuickFilterMenu(editor: editor, filter: filter, title: title)
            }
            if isQuick(filter.condition) {
                FilterControl(
                    filter: filter, condition: filter.condition, dataSource: dataSource,
                    domain: loader.domain, isLoading: loader.isLoading, compact: true
                ) { condition, live in
                    editor.setCondition(condition, filterId: filter.id, live: live)
                }
            } else {
                Button {
                    editor.openDialog(filter.id)
                } label: {
                    Text(describeCondition(filter.condition, dataSource, date: filter.date))
                        .font(.ui(Tokens.FontSize.sm))
                        .foregroundStyle(Theme.ink2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the filter dialog")
            }
        }
        .padding(Tokens.space[5])
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Filter on \(title)")
        .task(id: editor.cardRequest(filter.id)) {
            loader.load(editor.cardRequest(filter.id), session: editor.session)
        }
    }
}

/// The card's menu: which members the list offers, Edit, context and Remove
private struct QuickFilterMenu: View {
    let editor: FilterEditor
    let filter: Filter
    let title: String

    var body: some View {
        Menu {
            if needOf(filter.condition) == .members {
                Picker(
                    "Show",
                    selection: Binding(
                        get: { editor.relevance(of: filter.id) },
                        set: { editor.setRelevance($0, filterId: filter.id) })
                ) {
                    Text("All Values in Database").tag(DomainRelevance.all)
                    Text("All Values in Context").tag(DomainRelevance.context)
                    Text("Only Relevant Values").tag(DomainRelevance.relevant)
                }
                .pickerStyle(.inline)
                Divider()
            }
            Button("Edit Filter…") { editor.openDialog(filter.id) }
            if filter.stage == .dimension || filter.stage == .context {
                let inContext = filter.stage == .context
                Button(inContext ? "Remove from Context" : "Add to Context") {
                    editor.setContext(!inContext, filterId: filter.id)
                }
            }
            Divider()
            Button("Remove Filter", role: .destructive) { editor.remove(filter.id) }
        } label: {
            Image(systemName: "ellipsis.circle")
                .foregroundStyle(Theme.ink3)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("\(title) filter options")
    }
}

// MARK: The chips on the Filters shelf

extension View {
    /// A filter chip's ways into its dialog: double-click, Return and the context menu, which
    /// also holds Add to Context and Remove
    func filterChipActions(_ filter: Filter, title: String) -> some View {
        modifier(FilterChipActions(filter: filter, title: title))
    }
}

private struct FilterChipActions: ViewModifier {
    let filter: Filter
    let title: String

    @Environment(\.filterEditor) private var editor

    func body(content: Content) -> some View {
        if let editor {
            let rowLevel = filter.stage == .dimension || filter.stage == .context
            content
                .simultaneousGesture(TapGesture(count: 2).onEnded { editor.openDialog(filter.id) })
                .onKeyPress(.return) {
                    editor.openDialog(filter.id)
                    return .handled
                }
                .contextMenu {
                    Button("Edit Filter…") { editor.openDialog(filter.id) }
                    if rowLevel {
                        Button(filter.stage == .context ? "Remove from Context" : "Add to Context")
                        {
                            editor.setContext(filter.stage != .context, filterId: filter.id)
                        }
                    }
                    Divider()
                    Button("Remove") { editor.remove(filter.id) }
                }
                .accessibilityAction(named: "Edit filter") { editor.openDialog(filter.id) }
                .help(describeCondition(filter.condition, nil, date: filter.date))
        } else {
            content
        }
    }
}
