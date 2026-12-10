import DMCore
import DMShowMe
import DMSpec

// What the Marks card shows: its tabs, the mark each card draws and the encodings it offers
// (port of src/ui/marks/cards.ts and cardState.ts). Pure functions of the spec, so the card, the
// drag rules and the tests agree.

extension MarkType {
    /// The name in the mark type picker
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

    /// The choices of the picker, in its order
    static let menuOrder: [MarkType] = [
        .auto, .bar, .line, .area, .square, .circle, .shape, .text, .map, .pie, .gantt, .polygon,
    ]
}

extension ResolvedMarkType {
    var markType: MarkType { MarkType(rawValue: rawValue) ?? .auto }
    var label: String { markType.label }
}

/// Which Marks card is open: the first card (All), or the card of one measure pill on Rows or
/// Columns
enum CardTab: Hashable, Sendable {
    case all
    case measure(Id)
}

struct CardInfo: Hashable, Sendable {
    let tab: CardTab
    /// "All" or the measure, like "SUM(Sales)"
    let title: String
    /// The measure's own card. `nil` on a measure tab that still draws with All.
    let layer: MarksLayer?
}

/// The measures on one shelf that draw an axis
private func axisMeasures(_ pills: [Pill], _ dataSource: DataSource) -> [Pill] {
    pills.filter { resolvePill($0, dataSource)?.kind == .continuous }
}

/// After "All", one tab per measure on a shelf that holds two or more of them (stacked axes or a
/// dual axis). One measure per shelf, like a scatter plot, has a single card.
func cardTabs(_ sheet: Sheet, _ dataSource: DataSource) -> [CardInfo] {
    let all = CardInfo(tab: .all, title: "All", layer: sheet.layers[0])
    let measures = [sheet.rows, sheet.columns]
        .map { axisMeasures($0, dataSource) }
        .filter { $0.count >= 2 }
        .flatMap { $0 }
    return [all]
        + measures.map { pill in
            CardInfo(
                tab: .measure(pill.id), title: pillTitle(pillText(pill, dataSource)),
                layer: sheet.layers.first { $0.pillId == pill.id })
        }
}

/// The tab to show: the stored one while it still exists, else All
func currentCard(_ cards: [CardInfo], _ tab: CardTab) -> CardInfo {
    cards.first { $0.tab == tab } ?? cards[0]
}

/// The layer edits on the open card go to. A measure tab without its own card falls back to the
/// first card, like an undo that took the measure's card away.
func activeLayerId(_ sheet: Sheet, _ tab: CardTab) -> Id {
    if case .measure(let pillId) = tab, let own = sheet.layers.first(where: { $0.pillId == pillId })
    {
        return own.id
    }
    return sheet.layers[0].id
}

/// What a card draws. Automatic asks Show Me's rule, the same one the compiler runs, so the card
/// can't disagree with the chart.
func resolvedMarkType(_ sheet: Sheet, _ dataSource: DataSource, _ layer: MarksLayer)
    -> ResolvedMarkType
{
    ResolvedMarkType(layer.markType)
        ?? autoMarkType(sheet, fields: dataSource.fields, layerId: layer.id)
}

/// The drop targets on a card follow the mark it draws: Shape for shapes, Path for lines and
/// polygons, Angle for pies
func visibleEncodings(_ sheet: Sheet, _ dataSource: DataSource, _ layer: MarksLayer)
    -> [EncodingName]
{
    encodings(for: resolvedMarkType(sheet, dataSource, layer).markType)
}

/// Every pill on a card, in the order of its drop targets
func encodedPills(_ layer: MarksLayer) -> [(encoding: EncodingName, pill: Pill)] {
    var list: [(encoding: EncodingName, pill: Pill)] = []
    for single in [SingleEncoding.color, .size, .shape, .path, .angle] {
        if let pill = layer.encodings[single: single] { list.append((.single(single), pill)) }
    }
    for many in [ListEncoding.label, .detail, .tooltip] {
        for pill in layer.encodings[list: many] { list.append((.list(many), pill)) }
    }
    return list
}

extension EncodingName {
    /// The name of the tile. Label is the mark itself on a text mark, so it reads Text there.
    func tileLabel(on markType: ResolvedMarkType) -> String {
        if self == .list(.label) && markType == .text { return "Text" }
        return label
    }
}
