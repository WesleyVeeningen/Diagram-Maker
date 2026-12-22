import DMCore
import DMSpec
import SwiftUI

// The Columns and Rows shelves, and the Pages and Filters cards (port of src/ui/shell/Shelves.tsx;
// the Marks card is in Marks/). Every shelf and encoding is a drop target; every
// pill on them is a drag source.

/// Keyboard order of the targets, like the web: Columns, Rows, Pages, Filters, the Marks card,
/// then the data pane
enum TargetOrder {
    static let columns = 1
    static let rows = 2
    static let pages = 3
    static let filters = 4
    /// The encodings follow in their Marks card order: 50, 51, ...
    static let marks = 50
    static let dataPane = 100
}

/// A pill on a shelf or the Marks card: drag it to move, drag it off (or press Delete) to
/// remove, Space to move it from the keyboard
struct SheetPill: View {
    let pill: Pill
    let dataSource: DataSource
    /// Who the pill sits on, for VoiceOver: "SUM(Sales) on Columns"
    let place: String

    @Environment(\.dragController) private var controller

    var body: some View {
        let text = pillText(pill, dataSource)
        let title = pillTitle(text)
        SourceFocusReader { focused in PillChip(text: text, isFocused: focused) }
            .dragSource(.pill(pill.id), text: text) {
                controller?.session.drop(.pill(pill.id), on: .remove, slot: nil)
            }
            .drillToggle(pillId: pill.id, title: title)
            .contextMenu { PillMenu(pill: pill, dataSource: dataSource) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(title) on \(place)")
            .accessibilityHint("Space to move, Delete to remove")
            .accessibilityAddTraits(.isButton)
            .accessibilityActions { moveActions(title: title) }
    }

    /// "Move to Rows" and friends, for VoiceOver users who don't want to step through slots
    @ViewBuilder private func moveActions(title: String) -> some View {
        if let controller {
            ForEach(Shelf.allCases, id: \.self) { shelf in
                if shelf.label != place,
                    controller.session.verdict(.pill(pill.id), on: .shelf(shelf)) != .no
                {
                    Button("Move to \(shelf.label)") {
                        controller.session.drop(.pill(pill.id), on: .shelf(shelf), slot: nil)
                    }
                }
            }
            // The pill menu's choices that would change something, by their undo labels
            if let sheetId = controller.session.activeSheetId {
                ForEach(pillMenuGroups(sheetId, pill, dataSource).flatMap(\.items)) { item in
                    if item.checked != true && !item.disabled {
                        Button(item.command.label) { controller.session.dispatch(item.command) }
                    }
                }
            }
        }
    }
}

/// Reads whether the enclosing drag source has focus, so the chip can draw its ring
struct SourceFocusReader<Content: View>: View {
    @ViewBuilder let content: (Bool) -> Content
    @Environment(\.sourceIsFocused) private var focused

    var body: some View { content(focused) }
}

// MARK: Columns and Rows

struct ShelfRow: View {
    let shelf: Shelf
    let sheet: Sheet
    let dataSource: DataSource

    var body: some View {
        let pills = sheet.pills(on: shelf.name)
        HStack(spacing: 0) {
            Label {
                CapsLabel(shelf.label)
            } icon: {
                Image(systemName: shelf == .columns ? "square.split.2x1" : "square.split.1x2")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.ink3)
            }
            .labelStyle(.titleAndIcon)
            .frame(width: 92, alignment: .leading)
            .padding(.leading, Tokens.space[5])

            HStack(spacing: Tokens.space[3]) {
                ForEach(pills, id: \.id) { pill in
                    SheetPill(pill: pill, dataSource: dataSource, place: shelf.label)
                }
            }
            .padding(.horizontal, Tokens.space[3])
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .dropList(.shelf(shelf), items: pills.map { .pill($0.id) })
            .background(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .fill(Theme.sunken.opacity(pills.isEmpty ? 1 : 0.6))
            )
            .dropTarget(
                .shelf(shelf), layout: .horizontal,
                order: shelf == .columns ? TargetOrder.columns : TargetOrder.rows,
                radius: Tokens.Radius.control
            )
            .padding(.vertical, 5)
            .padding(.trailing, Tokens.space[5])
        }
        .frame(height: Tokens.Layout.shelfHeight)
        .background(Theme.panel)
        .overlay(alignment: .bottom) { Rule() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(shelf.label) shelf")
    }
}

/// A 1 pt hairline in `rule`
struct Rule: View {
    var vertical = false

    var body: some View {
        Theme.rule.frame(width: vertical ? 1 : nil, height: vertical ? nil : 1)
    }
}

// MARK: Cards

/// A card in the cards column: a caps heading and a body, split by hairlines, not boxed
struct Card<Content: View>: View {
    let title: String
    var count: Int?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            HStack {
                CapsLabel(title)
                Spacer()
                if let count, count > 0 {
                    Text("\(count)")
                        .font(.ui(Tokens.FontSize.xs, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(Theme.ink3)
                }
            }
            content
        }
        .padding(Tokens.space[5])
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(title)
    }
}

/// The dashed well an empty card shows
struct EmptyWell: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.ui(Tokens.FontSize.xs))
            .foregroundStyle(Theme.ink3)
            .frame(maxWidth: .infinity, minHeight: 30)
            .background(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .strokeBorder(Theme.ruleStrong, style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            )
    }
}

struct PagesCard: View {
    let sheet: Sheet
    let dataSource: DataSource

    var body: some View {
        Card(title: "Pages") {
            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                ForEach(sheet.pages, id: \.id) { pill in
                    SheetPill(pill: pill, dataSource: dataSource, place: "Pages")
                }
                if sheet.pages.isEmpty { EmptyWell(text: "Drop a field to page through") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .dropList(.shelf(.pages), items: sheet.pages.map { .pill($0.id) })
        }
        .dropTarget(.shelf(.pages), layout: .vertical, order: TargetOrder.pages)
    }
}

struct FiltersCard: View {
    let sheet: Sheet
    let dataSource: DataSource

    @Environment(\.dragController) private var controller

    var body: some View {
        Card(title: "Filters", count: sheet.filters.count) {
            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                ForEach(sheet.filters, id: \.id) { filter in
                    filterChip(filter)
                }
                if sheet.filters.isEmpty { EmptyWell(text: "Drop a field to filter") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .dropList(.filters, items: sheet.filters.map { .filter($0.id) })
        }
        .dropTarget(.filters, layout: .endOnly, order: TargetOrder.filters)
    }

    private func filterChip(_ filter: Filter) -> some View {
        let text = filterText(filter)
        return SourceFocusReader { focused in PillChip(text: text, isFocused: focused) }
            .dragSource(.filter(filter.id), text: text) {
                controller?.session.drop(.filter(filter.id), on: .remove, slot: nil)
            }
            .accessibilityElement(children: .ignore)
            .filterChipActions(filter, title: pillTitle(text))
            .accessibilityLabel("Filter on \(pillTitle(text))")
            .accessibilityHint("Return to edit, Delete to remove")
    }

    private func filterText(_ filter: Filter) -> PillText {
        let field = findField(dataSource, filter.field)
        let name = field?.name.string ?? filter.field.string
        if let aggregation = filter.aggregation {
            return PillText(
                prefix: aggregation.shortLabel, name: name, kind: .continuous, field: field)
        }
        let prefix: String? =
            switch filter.date {
            case .part(let part): part.rawValue.uppercased()
            case .trunc(let level): level.rawValue.uppercased()
            case .exact, nil: nil
            }
        return PillText(prefix: prefix, name: name, kind: .discrete, field: field)
    }
}
