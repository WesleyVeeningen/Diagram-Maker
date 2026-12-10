import DMCore
import DMSpec
import SwiftUI

// The Columns and Rows shelves, and the Pages, Filters and Marks cards (port of
// src/ui/shell/Shelves.tsx and the Marks card). Every shelf and encoding is a drop target; every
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
            if resolvePill(pill, dataSource)?.role == .measure {
                ForEach(PillMenu.aggregations, id: \.0) { aggregation, name in
                    Button("Change to \(name)") {
                        controller.session.setAggregation(aggregation, pillId: pill.id)
                    }
                }
            }
            Button("Remove \(title)") {
                controller.session.drop(.pill(pill.id), on: .remove, slot: nil)
            }
        }
    }
}

/// The pill menu (a right-click on the pill): its aggregation, and taking it off the view. Only
/// SUM, AVG and COUNT for now; the full list comes with the pill menu's own issue.
struct PillMenu: View {
    let pill: Pill
    let dataSource: DataSource

    @Environment(\.dragController) private var controller

    static let aggregations: [(Aggregation, String)] = [
        (.sum, "Sum"), (.avg, "Average"), (.count, "Count"),
    ]

    var body: some View {
        if let controller, let resolved = resolvePill(pill, dataSource) {
            if resolved.role == .measure {
                Picker("Measure", selection: aggregation(resolved, controller)) {
                    ForEach(Self.aggregations, id: \.0) { aggregation, name in
                        Text(name).tag(aggregation)
                    }
                }
                .pickerStyle(.inline)
                Divider()
            }
            Button("Remove") {
                controller.session.drop(.pill(pill.id), on: .remove, slot: nil)
            }
        }
    }

    private func aggregation(_ resolved: ResolvedPill, _ controller: DragController)
        -> Binding<Aggregation>
    {
        Binding(
            get: { resolved.aggregation ?? .sum },
            set: { controller.session.setAggregation($0, pillId: pill.id) })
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
            .accessibilityLabel("Filter on \(pillTitle(text))")
            .accessibilityHint("Delete to remove")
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

// MARK: Marks

extension MarkType {
    var label: String {
        switch self {
        case .auto: "Automatic"
        case .bar: "Bar"
        case .line: "Line"
        case .area: "Area"
        case .square: "Square"
        case .circle: "Circle"
        case .shape: "Shape"
        case .text: "Text"
        case .map: "Map"
        case .pie: "Pie"
        case .gantt: "Gantt Bar"
        case .polygon: "Polygon"
        }
    }
}

extension EncodingName {
    var symbol: String {
        switch self {
        case .single(.color): "paintpalette"
        case .single(.size): "circle.circle"
        case .single(.shape): "star.square.on.square"
        case .single(.path): "point.topleft.down.to.point.bottomright.curvepath"
        case .single(.angle): "chart.pie"
        case .list(.label): "textformat"
        case .list(.detail): "circle.grid.2x2"
        case .list(.tooltip): "text.bubble"
        }
    }

    func pills(_ layer: MarksLayer) -> [Pill] {
        switch self {
        case .single(let single): layer.encodings[single: single].map { [$0] } ?? []
        case .list(let list): layer.encodings[list: list]
        }
    }
}

struct MarksCard: View {
    let sheet: Sheet
    let dataSource: DataSource

    @Environment(\.dragController) private var controller

    var body: some View {
        let layer = sheet.layers[0]
        let resolved =
            layer.markType == .auto
            ? autoMarkType(sheet, dataSource, layerId: layer.id) : layer.markType
        let offered = encodings(for: resolved)
        Card(title: "Marks") {
            Picker("Mark type", selection: markTypeBinding(layer)) {
                Text("Automatic (\(resolved.label))").tag(MarkType.auto)
                Divider()
                ForEach(MarkType.menuOrder.filter { $0 != .auto }, id: \.self) { type in
                    Text(type.label).tag(type)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .controlSize(.regular)

            LazyVGrid(
                columns: Array(
                    repeating: GridItem(.flexible(), spacing: Tokens.space[2]), count: 3),
                spacing: Tokens.space[2]
            ) {
                ForEach(Array(offered.enumerated()), id: \.element) { index, encoding in
                    EncodingTile(
                        encoding: encoding, layerId: layer.id, order: TargetOrder.marks + index)
                }
            }

            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                ForEach(offered, id: \.self) { encoding in
                    ForEach(encoding.pills(layer), id: \.id) { pill in
                        HStack(spacing: Tokens.space[3]) {
                            Image(systemName: encoding.symbol)
                                .font(.system(size: 11))
                                .foregroundStyle(Theme.ink3)
                                .frame(width: 16)
                                .accessibilityHidden(true)
                            SheetPill(pill: pill, dataSource: dataSource, place: encoding.label)
                        }
                    }
                }
            }
        }
    }

    private func markTypeBinding(_ layer: MarksLayer) -> Binding<MarkType> {
        Binding {
            layer.markType
        } set: { type in
            controller?.session.setMarkType(type, layerId: layer.id)
        }
    }
}

extension MarkType {
    /// The choices of the Marks card's menu, in its order
    static let menuOrder: [MarkType] = [
        .auto, .bar, .line, .area, .square, .circle, .shape, .text, .map, .pie, .gantt, .polygon,
    ]
}

/// One encoding on the Marks card, and its drop target
struct EncodingTile: View {
    let encoding: EncodingName
    let layerId: Id
    let order: Int

    @State private var isHovered = false

    var body: some View {
        VStack(spacing: Tokens.space[1]) {
            Image(systemName: encoding.symbol)
                .font(.system(size: 13))
                .foregroundStyle(Theme.ink2)
            Text(encoding.label)
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink2)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(isHovered ? Theme.hover : .clear)
        )
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .dropTarget(
            .encoding(encoding, layerId: layerId), layout: .single, order: order,
            radius: Tokens.Radius.control
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(encoding.label)
    }
}
