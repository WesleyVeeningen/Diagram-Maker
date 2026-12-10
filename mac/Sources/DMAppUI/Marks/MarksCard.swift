import DMCore
import DMSession
import DMShowMe
import DMSpec
import SwiftUI

// The Marks card (port of src/ui/marks/MarksCard.tsx): a tab per measure once a shelf holds two
// or more of them, the mark type (Automatic names what it picked), the encoding wells and the
// pills on them. Every well is a drop target that asks the ported `canDrop`; drops land on the
// card on screen.
//
// Motion: none. Switching tabs, picking a mark type and dropping are things a user does tens of
// times a session, and the chart's own 150 ms crossfade already says what changed.

struct MarksCard: View {
    let sheet: Sheet
    let dataSource: DataSource

    /// The open card per sheet. UI state: not in the spec, not an undo step.
    @State private var tabs: [Id: CardTab] = [:]
    @Environment(\.dragController) private var controller

    var body: some View {
        let cards = cardTabs(sheet, dataSource)
        let card = currentCard(cards, tabs[sheet.id] ?? .all)
        Card(title: "Marks") {
            if cards.count > 1 {
                CardTabsRow(cards: cards, current: card) { tabs[sheet.id] = $0 }
            }
            if let layer = card.layer {
                CardEditor(sheet: sheet, dataSource: dataSource, card: card, layer: layer)
            } else if case .measure(let pillId) = card.tab {
                SharedCard(title: card.title) {
                    controller?.session.dispatch(
                        separateCardCommand(sheetId: sheet.id, pillId: pillId, title: card.title))
                }
            }
        }
    }
}

/// "All", then one tab per measure. A measure with marks of its own carries an accent dot.
/// Arrow keys move along the tabs; the change is instant.
private struct CardTabsRow: View {
    let cards: [CardInfo]
    let current: CardInfo
    let select: (CardTab) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                ForEach(cards, id: \.tab) { card in
                    CardTabButton(
                        card: card, isSelected: card.tab == current.tab,
                        hasOwnMarks: card.tab != .all && card.layer != nil
                    ) { select(card.tab) }
                }
            }
        }
        .overlay(alignment: .bottom) { Rule() }
        .focusable()
        .onKeyPress(keys: [.leftArrow, .rightArrow]) { press in
            guard let index = cards.firstIndex(where: { $0.tab == current.tab }) else {
                return .ignored
            }
            let step = press.key == .rightArrow ? 1 : -1
            select(cards[(index + step + cards.count) % cards.count].tab)
            return .handled
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Marks cards")
    }
}

private struct CardTabButton: View {
    let card: CardInfo
    let isSelected: Bool
    let hasOwnMarks: Bool
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: Tokens.space[2]) {
                Text(card.title)
                    .font(.ui(Tokens.FontSize.xs, weight: isSelected ? .semibold : .regular))
                    .lineLimit(1)
                if hasOwnMarks {
                    Circle().fill(Theme.accentStrong).frame(width: 5, height: 5)
                        .accessibilityHidden(true)
                }
            }
            .foregroundStyle(isSelected ? Theme.ink1 : isHovered ? Theme.ink1 : Theme.ink2)
            .padding(.horizontal, Tokens.space[3])
            .frame(height: 24)
            .overlay(alignment: .bottom) {
                if isSelected { Theme.accentStrong.frame(height: 2) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .help(card.title)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
        .accessibilityValue(hasOwnMarks ? "its own marks" : "")
    }
}

/// The mark type, the wells and the pills of one card
private struct CardEditor: View {
    let sheet: Sheet
    let dataSource: DataSource
    let card: CardInfo
    let layer: MarksLayer

    @Environment(\.dragController) private var controller

    var body: some View {
        let resolved = resolvedMarkType(sheet, dataSource, layer)
        let offered = encodings(for: resolved.markType)
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            MarkTypePicker(layer: layer, resolved: resolved) { markType in
                controller?.session.dispatch(
                    setMarkTypeCommand(sheetId: sheet.id, layerId: layer.id, markType: markType))
            }

            LazyVGrid(
                columns: Array(
                    repeating: GridItem(.flexible(), spacing: Tokens.space[2]), count: 3),
                spacing: Tokens.space[2]
            ) {
                ForEach(Array(offered.enumerated()), id: \.element) { index, encoding in
                    EncodingTile(
                        encoding: encoding, title: encoding.tileLabel(on: resolved),
                        isFilled: !encoding.pills(layer).isEmpty, layerId: layer.id,
                        order: TargetOrder.marks + index)
                }
            }

            let pills = encodedPills(layer)
            if !pills.isEmpty {
                VStack(alignment: .leading, spacing: Tokens.space[3]) {
                    ForEach(pills, id: \.pill.id) { encoding, pill in
                        HStack(spacing: Tokens.space[3]) {
                            Image(systemName: encoding.symbol)
                                .font(.system(size: 11))
                                .foregroundStyle(Theme.ink3)
                                .frame(width: 16)
                                .help(encoding.label)
                                .accessibilityHidden(true)
                            SheetPill(pill: pill, dataSource: dataSource, place: encoding.label)
                        }
                    }
                }
            }

            if card.tab != .all {
                OwnCardNote {
                    controller?.session.dispatch(
                        shareCardCommand(sheetId: sheet.id, layerId: layer.id, title: card.title))
                }
            }
        }
    }
}

/// The picker reads "Automatic" with what it picked beside it, muted, so the card can't hide
/// which mark the chart draws. The menu is the system's.
private struct MarkTypePicker: View {
    let layer: MarksLayer
    let resolved: ResolvedMarkType
    let pick: (MarkType) -> Void

    @State private var isHovered = false

    var body: some View {
        Menu {
            Picker("Mark type", selection: Binding(get: { layer.markType }, set: pick)) {
                Text("Automatic").tag(MarkType.auto)
                Divider()
                ForEach(MarkType.menuOrder.dropFirst(), id: \.self) { type in
                    Text(type.label).tag(type)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            HStack(spacing: Tokens.space[3]) {
                Glyph(drawing: resolved.glyph, size: 14)
                    .foregroundStyle(Theme.ink2)
                Text(layer.markType.label)
                    .font(.ui(Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink1)
                if layer.markType == .auto {
                    Text(resolved.label)
                        .font(.ui(Tokens.FontSize.md))
                        .foregroundStyle(Theme.ink3)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, Tokens.space[4])
            .frame(height: 26)
            .background(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .fill(isHovered ? Theme.hover : Theme.sunken)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .strokeBorder(Theme.rule, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .onHover { isHovered = $0 }
        .accessibilityLabel("Mark type")
        .accessibilityValue(
            layer.markType == .auto ? "Automatic, draws \(resolved.label)" : layer.markType.label)
    }
}

/// One encoding on the Marks card and its drop target. A well that holds a pill reads stronger.
struct EncodingTile: View {
    let encoding: EncodingName
    let title: String
    let isFilled: Bool
    let layerId: Id
    let order: Int

    @State private var isHovered = false

    var body: some View {
        VStack(spacing: Tokens.space[1]) {
            Image(systemName: encoding.symbol)
                .font(.system(size: 13))
                .foregroundStyle(isFilled ? Theme.accentStrong : Theme.ink2)
            Text(title)
                .font(.ui(Tokens.FontSize.xs, weight: isFilled ? .medium : .regular))
                .foregroundStyle(isFilled ? Theme.ink1 : Theme.ink2)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(isHovered ? Theme.hover : .clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .strokeBorder(Theme.rule, lineWidth: 1)
        )
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .dropTarget(
            .encoding(encoding, layerId: layerId), layout: .single, order: order,
            radius: Tokens.Radius.control
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(isFilled ? "has a field" : "empty")
    }
}

/// A measure tab that still draws with All: offer it a card of its own
private struct SharedCard: View {
    let title: String
    let separate: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            (Text(title).font(.code(Tokens.FontSize.sm)).foregroundStyle(Theme.ink1)
                + Text(" uses the All marks.").foregroundStyle(Theme.ink2))
                .font(.ui(Tokens.FontSize.sm))
                .fixedSize(horizontal: false, vertical: true)
            Button("Give It Its Own Marks", action: separate)
                .controlSize(.small)
        }
    }
}

/// On a measure's own card: what it means, and the way back to All
private struct OwnCardNote: View {
    let share: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[2]) {
            Text("These marks are kept with the sheet. The chart draws one set of marks for now.")
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
            Button("Use the All Marks", action: share)
                .buttonStyle(.link)
                .font(.ui(Tokens.FontSize.xs))
        }
    }
}

extension EncodingName {
    /// SF Symbols for the encodings, like the field type icons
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
