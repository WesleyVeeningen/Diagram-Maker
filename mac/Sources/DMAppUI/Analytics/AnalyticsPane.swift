import DMCore
import DMSession
import DMSpec
import SwiftUI

/// The left pane with its Data / Analytics switch on top. The data pane is passed in as it is;
/// switching is instant, it's a tab.
struct AnalyticsSidebar<DataContent: View>: View {
    @Bindable var analytics: AnalyticsModel
    let data: DataContent

    init(analytics: AnalyticsModel, @ViewBuilder data: () -> DataContent) {
        self.analytics = analytics
        self.data = data()
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("Left pane", selection: $analytics.tab) {
                ForEach(AnalyticsModel.Tab.allCases, id: \.self) { tab in
                    Text(tab.rawValue).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(.small)
            .padding(.horizontal, Tokens.space[5])
            .padding(.top, Tokens.space[4])
            switch analytics.tab {
            case .data:
                data
            case .analytics:
                AnalyticsPane(
                    sheet: analytics.session.activeSheet,
                    dataSource: analytics.session.activeDataSource
                )
                .frame(maxHeight: .infinity, alignment: .top)
            }
        }
        .background(SidebarBackground())
        .environment(\.analytics, analytics)
    }
}

/// The Analytics tab (port of src/ui/analytics/AnalyticsPane.tsx): items to drag onto the
/// view, grouped, and what the sheet already shows, each with Edit and Remove. Return or Space
/// on an item picks it from the keyboard: focus moves to the drop targets.
struct AnalyticsPane: View {
    let sheet: Sheet?
    let dataSource: DataSource?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.space[4]) {
                if let sheet {
                    ForEach(PaletteGroup.allCases, id: \.self) { group in
                        PaletteSection(
                            group: group, items: PaletteItem.all.filter { $0.group == group })
                    }
                    VStack(alignment: .leading, spacing: Tokens.space[2]) {
                        CapsLabel("In this view")
                            .padding(.horizontal, Tokens.space[2])
                            .frame(height: 24)
                            .accessibilityAddTraits(.isHeader)
                        AnalyticsItemList(sheet: sheet, dataSource: dataSource)
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Analytics in this view")
                } else {
                    EmptyNote("Open a sheet to add analytics.")
                }
            }
            .padding(.horizontal, Tokens.space[4])
            .padding(.vertical, Tokens.space[4])
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Analytics")
    }
}

private struct EmptyNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.ui(Tokens.FontSize.sm))
            .foregroundStyle(Theme.ink3)
            .padding(.horizontal, Tokens.space[4])
            .padding(.vertical, Tokens.space[2])
    }
}

/// One palette group, folding like the data pane's sections
private struct PaletteSection: View {
    let group: PaletteGroup
    let items: [PaletteItem]

    @State private var isOpen = true

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[1]) {
            Button {
                isOpen.toggle()
            } label: {
                HStack(spacing: Tokens.space[3]) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                    CapsLabel(group.rawValue)
                    Spacer()
                }
                .padding(.horizontal, Tokens.space[2])
                .frame(height: 24)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(group.rawValue)
            .accessibilityValue(isOpen ? "expanded" : "collapsed")
            if isOpen {
                ForEach(items) { item in PaletteRow(item: item) }
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// An item to drag onto the view. A press scales it a touch; once the pointer travels it
/// becomes a drag whose ghost follows the pointer.
struct PaletteRow: View {
    let item: PaletteItem

    /// Travel before a press becomes a drag, so a click stays a click
    static let slop: CGFloat = 4

    @Environment(\.analytics) private var analytics
    @State private var isHovered = false
    @State private var isPressed = false
    @FocusState private var isFocused: Bool

    var body: some View {
        let dragging = analytics?.drag?.item == item
        HStack(spacing: Tokens.space[4]) {
            AnalyticsGlyph(item.key, size: 14)
                .foregroundStyle(isFocused ? Theme.accentStrong : Theme.ink3)
                .frame(width: 14)
            Text(item.label)
                .font(.ui(Tokens.FontSize.md))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: 26)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(isFocused || dragging ? Theme.selected : isHovered ? Theme.hover : .clear)
        )
        .overlay {
            if isFocused {
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .strokeBorder(Theme.focusRing, lineWidth: 2)
            }
        }
        .contentShape(Rectangle())
        .opacity(dragging ? 0.55 : 1)
        .scaleEffect(isPressed ? 0.97 : 1)
        .animation(.easeOutToken(0.1), value: isPressed)
        .onHover { isHovered = $0 }
        .gesture(pointerGesture)
        .focusable()
        .focusEffectDisabled()
        .focused($isFocused)
        .onKeyPress(keys: [.return, .space]) { _ in
            analytics?.pick(item)
            return .handled
        }
        .onChange(of: analytics?.focusRequest) { _, request in
            if request == item.key {
                isFocused = true
                analytics?.focusRequest = nil
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.label)
        .accessibilityHint("Drag it onto the view, or press Return to pick where it goes")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { analytics?.pick(item) }
    }

    private var pointerGesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .shell)
            .onChanged { value in
                guard let analytics else { return }
                let travel = hypot(value.translation.width, value.translation.height)
                if analytics.drag == nil && travel < Self.slop {
                    isPressed = true
                    return
                }
                isPressed = false
                analytics.pointerMoved(item, to: value.location)
            }
            .onEnded { value in
                isPressed = false
                analytics?.pointerEnded(at: value.location)
            }
    }
}

/// What the sheet shows: its items, and Totals when grand totals or subtotals are on
struct AnalyticsItemList: View {
    let sheet: Sheet
    let dataSource: DataSource?

    @Environment(\.analytics) private var analytics

    var body: some View {
        let totals = totalsSummary(sheet)
        if sheet.analytics.isEmpty && totals == nil {
            EmptyNote("Drag an item onto the view to add it.")
        } else {
            let captions = pillCaptions(sheet, dataSource)
            VStack(spacing: Tokens.space[1]) {
                ForEach(sheet.analytics, id: \.id) { item in
                    let label = itemLabel(item)
                    AnalyticsItemRow(
                        label: label, detail: itemDetail(item, captions: captions),
                        edit: item.isEditable ? { analytics?.editing = .item(item.id) } : nil,
                        remove: { analytics?.remove(item, from: sheet) })
                }
                if let totals {
                    AnalyticsItemRow(
                        label: "Totals", detail: totals,
                        edit: { analytics?.editing = .totals },
                        remove: { analytics?.removeTotals(from: sheet) })
                }
            }
        }
    }
}

/// One row of the list: its name and where it is drawn, Edit and Remove, the same in its
/// context menu
struct AnalyticsItemRow: View {
    let label: String
    let detail: String
    /// `nil` where the Mac has no dialog for the item yet
    let edit: (() -> Void)?
    let remove: () -> Void

    @State private var isHovered = false

    var body: some View {
        HStack(spacing: Tokens.space[1]) {
            VStack(alignment: .leading, spacing: 0) {
                Text(label)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink1)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.ui(Tokens.FontSize.xs))
                        .foregroundStyle(Theme.ink3)
                }
            }
            .lineLimit(1)
            .truncationMode(.tail)
            Spacer(minLength: Tokens.space[2])
            if let edit {
                RowIconButton(symbol: "pencil", label: "Edit \(label)", action: edit)
            }
            RowIconButton(symbol: "xmark", label: "Remove \(label)", action: remove)
        }
        .padding(.leading, Tokens.space[4])
        .padding(.trailing, Tokens.space[2])
        .padding(.vertical, Tokens.space[2])
        .frame(minHeight: 36)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(isHovered ? Theme.hover : .clear)
        )
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .contextMenu {
            if let edit { Button("Edit…", action: edit) }
            Button("Remove", action: remove)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct RowIconButton: View {
    let symbol: String
    let label: String
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(isHovered ? Theme.ink1 : Theme.ink3)
                .frame(width: 22, height: 22)
                .background(
                    RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                        .fill(isHovered ? Theme.hover : .clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .help(label)
        .accessibilityLabel(label)
    }
}

/// Captions of the pills on Rows and Columns, like "SUM(Sales)"
func pillCaptions(_ sheet: Sheet, _ dataSource: DataSource?) -> [Id: String] {
    var captions: [Id: String] = [:]
    for pill in sheet.rows + sheet.columns {
        captions[pill.id] = dataSource.map { pillTitle(pillText(pill, $0)) } ?? pill.field.string
    }
    return captions
}

/// Where an item is drawn: "SUM(Sales) · Pane", or "Every pane" for a trend line
func itemDetail(_ item: AnalyticsItem, captions: [Id: String]) -> String {
    if let placement = item.placement {
        return "\(captions[placement.axisPillId] ?? "Axis") · \(placement.scope.label)"
    }
    if case .trendLine = item { return "Every pane" }
    return ""
}

extension AnalyticsItem {
    /// Items with a dialog on the Mac. Box plots, forecasts and clusters get theirs with #112.
    var isEditable: Bool {
        switch self {
        case .referenceLine, .referenceBand, .distributionBand, .trendLine: true
        case .boxPlot, .forecast, .cluster: false
        }
    }
}
