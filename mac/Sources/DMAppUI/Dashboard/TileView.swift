import AppKit
import DMCore
import DMDashboard
import DMRender
import DMSession
import DMSpec
import SwiftUI
import UniformTypeIdentifiers

/// One tile: a card inset in its rectangle, with a grip to drag it by. Click selects it; Delete
/// removes it; the arrows nudge a floating one (a pixel, ten with Shift), with no animation:
/// keyboard actions never animate.
struct TileView: View {
    let session: WorkbookSession
    let state: DashboardState
    let pointer: DashboardPointer
    let zone: SolvedZone
    let isSelected: Bool
    /// The side a drag would split this tile on, while one is over it
    let dropEdge: DropEdge?

    @State private var hovered = false
    @State private var moveStart: DMDashboard.Rect?
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The gap between a tile's rectangle and its card
    static let inset = Double(Tokens.space[2])

    private var name: String { tileName(zone.item, session.workbook) }

    var body: some View {
        let highlighted = isSelected || dropEdge != nil
        TileContent(session: session, state: state, zone: zone)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Theme.canvas)
            .clipShape(RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                    .strokeBorder(
                        highlighted ? Theme.accentStrong : Theme.rule,
                        lineWidth: highlighted ? 2 : 1)
            )
            .shadow(
                color: .black.opacity(zone.floating ? (isSelected ? 0.18 : 0.1) : 0),
                radius: zone.floating ? 10 : 0, y: zone.floating ? 3 : 0
            )
            .overlay(alignment: .top) { grip }
            .padding(Self.inset)
            .contentShape(Rectangle())
            .onHover { hovered = $0 }
            .simultaneousGesture(TapGesture().onEnded { select() })
            .focusable()
            .focused($focused)
            .focusEffectDisabled()
            .onKeyPress(keys: [.delete, .deleteForward]) { _ in
                withoutAnimation { state.remove(zone.nodeId) }
                return .handled
            }
            .onKeyPress(.escape) {
                state.selectedId = nil
                return .handled
            }
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow]) { press in
                guard zone.floating else { return .ignored }
                let step = press.modifiers.contains(.shift) ? 10.0 : 1.0
                let delta: DMDashboard.Point =
                    switch press.key {
                    case .leftArrow: DMDashboard.Point(x: -step, y: 0)
                    case .rightArrow: DMDashboard.Point(x: step, y: 0)
                    case .upArrow: DMDashboard.Point(x: 0, y: -step)
                    default: DMDashboard.Point(x: 0, y: step)
                    }
                withoutAnimation { state.nudge(zone.nodeId, by: delta) }
                return .handled
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(name)
            .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    private func select() {
        state.selectedId = zone.nodeId
        focused = true
    }

    /// The grip at the top of the card: a short bar that shows on hover and while selected.
    /// A tiled tile drags like a pane entry; a floating one follows the pointer 1:1.
    private var grip: some View {
        Capsule()
            .fill(Theme.ink3)
            .frame(width: 28, height: 4)
            .opacity(isSelected ? 0.55 : hovered ? 0.4 : 0)
            .animation(.easeOutToken(0.12), value: hovered)
            .frame(width: 56, height: 16)
            .contentShape(Rectangle())
            .pointerStyle(.grabIdle)
            .help(
                zone.floating
                    ? "Drag to move. Hold Shift to tile it."
                    : "Drag to move. Hold Shift to float it."
            )
            .modifier(GripGesture(tile: self))
            .accessibilityHidden(true)
    }

    struct GripGesture: ViewModifier {
        let tile: TileView

        func body(content: Content) -> some View {
            if tile.zone.floating {
                content.gesture(floatingMove)
            } else {
                content
                    .simultaneousGesture(TapGesture().onEnded { tile.select() })
                    .dashboardDrag(
                        .move(nodeId: tile.zone.nodeId), label: tile.name, state: tile.state,
                        pointer: tile.pointer, reduceMotion: tile.reduceMotion)
            }
        }

        private var floatingMove: some Gesture {
            DragGesture(minimumDistance: 1, coordinateSpace: .dashboard)
                .onChanged { value in
                    let state = tile.state
                    let pointer = tile.pointer
                    let id = tile.zone.nodeId
                    guard !pointer.cancelled else { return }
                    let from = tile.moveStart ?? tile.zone.rect
                    if tile.moveStart == nil {
                        tile.moveStart = from
                        state.selectedId = id
                        pointer.watchEscape {
                            state.endFloatingMove(id, from: from, by: nil, shift: false)
                        }
                    }
                    withoutAnimation {
                        state.dragFloating(
                            id, from: from, by: point(value.translation),
                            shift: NSEvent.modifierFlags.contains(.shift))
                    }
                }
                .onEnded { value in
                    let from = tile.moveStart ?? tile.zone.rect
                    tile.moveStart = nil
                    guard !tile.pointer.finish() else { return }
                    let shift = NSEvent.modifierFlags.contains(.shift)
                    // Back in the tiles, the neighbours make room with the landing spring
                    withAnimation(shift ? landing(tile.reduceMotion) : nil) {
                        tile.state.endFloatingMove(
                            tile.zone.nodeId, from: from, by: point(value.translation), shift: shift
                        )
                    }
                }
        }
    }
}

/// What a tile shows
struct TileContent: View {
    let session: WorkbookSession
    let state: DashboardState
    let zone: SolvedZone

    var body: some View {
        switch zone.item {
        case .sheet(let item):
            SheetTile(session: session, tile: tile, item: item)
        case .text(let text):
            Text(text.isBlank ? "Text" : text.string)
                .font(.ui(Tokens.FontSize.xl, weight: .semibold))
                .tracking(-0.2)
                .foregroundStyle(text.isBlank ? Theme.ink3 : Theme.ink1)
                .lineLimit(nil)
                .padding(.horizontal, Tokens.space[5])
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        case .image(let image):
            ImageTile(state: state, nodeId: zone.nodeId, image: image)
        case .blank:
            Color.clear.accessibilityLabel("Blank")
        case .legend(let legend):
            LegendTile(session: session, tile: tile, item: legend)
        case .filterCard(let card):
            QuickFilterTile(session: session, state: state, card: card)
        case .parameterControl(let control):
            Placeholder(
                symbol: "slider.horizontal.3",
                title: session.workbook.parameters.first { $0.id == control.parameterId }?.name
                    .string ?? "Parameter",
                detail: parameterValue(control.parameterId))
        case .webPage(let url):
            Placeholder(symbol: "globe", title: "Web Page", detail: url.string)
        case .navigation(_, let label):
            Placeholder(symbol: "arrow.right.circle", title: label.string, detail: "Navigation")
        }
    }

    private var tile: TileRef { TileRef(dashboardId: state.dashboardId, nodeId: zone.nodeId) }

    private func parameterValue(_ id: Id) -> String {
        guard let parameter = session.workbook.parameters.first(where: { $0.id == id }) else {
            return "Missing parameter"
        }
        return "Value \(scalarText(parameter.value))"
    }
}

/// A sheet on the dashboard: its title and its chart, from the tile's own pipeline at the tile's
/// own size
struct SheetTile: View {
    let session: WorkbookSession
    let tile: TileRef
    let item: SheetItem

    var body: some View {
        let sheet = findSheet(session.workbook, item.sheetId)
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            if item.showTitle {
                Text(sheet?.name.string ?? "Missing sheet")
                    .font(.ui(Tokens.FontSize.md, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            if let sheet, let view = session.tileView(tile) {
                ZStack {
                    ChartRepresentable(sheetView: view) { viewport in
                        session.setViewport(viewport, for: view)
                    }
                    .accessibilityLabel("\(sheet.name.string) chart")
                    TileStatus(view: view)
                }
            } else {
                Text("This sheet is missing")
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink3)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(.horizontal, Tokens.space[5])
        .padding(.top, Tokens.space[5])
        .padding(.bottom, Tokens.space[4])
    }
}

/// Over a tile's chart: why it can't draw, while there is no chart underneath to keep
struct TileStatus: View {
    let view: SheetView

    var body: some View {
        if view.scene == nil, let message {
            Text(message)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center)
                .padding(Tokens.space[4])
        }
    }

    private var message: String? {
        switch view.phase {
        case .idle: "This sheet is empty"
        case .loading: nil
        case .ready: nil
        case .failed(let message): message
        }
    }
}

/// A legend tile: one legend of a sheet's Marks card, drawn from the tile's own view of it
struct LegendTile: View {
    let session: WorkbookSession
    let tile: TileRef
    let item: LegendItem

    var body: some View {
        let legends = session.tileView(tile)?.scene?.legends.filter(matches) ?? []
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: Tokens.space[5]) {
                ForEach(Array(legends.enumerated()), id: \.offset) { _, legend in
                    LegendCard(legend: legend) { _ in }
                }
                if legends.isEmpty {
                    Placeholder(
                        symbol: "paintpalette",
                        title: "\(item.encoding.rawValue.capitalized) legend",
                        detail:
                            "\(findSheet(session.workbook, item.sheetId)?.name.string ?? "Missing sheet") has none yet"
                    )
                }
            }
            .padding(Tokens.space[5])
        }
        .scrollIndicators(.never)
    }

    private func matches(_ legend: SceneLegend) -> Bool {
        switch item.encoding {
        case .color: legend.kind != .size && !legend.title.lowercased().hasPrefix("shape")
        case .size: legend.kind == .size
        case .shape: legend.kind == .categorical && legend.title.lowercased().hasPrefix("shape")
        }
    }
}

/// A quick filter: the field's members with a checkbox each, from DuckDB. Clicking one keeps or
/// drops it on the sheet's filter, one undo step, and every tile of that sheet draws again.
struct QuickFilterTile: View {
    let session: WorkbookSession
    let state: DashboardState
    let card: FilterCardItem

    private var members: [Scalar]? { state.members[state.memberKey(card)] }

    private var filter: Filter? {
        findSheet(session.workbook, card.sheetId)?.filters.first { $0.id == card.filterId }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            CapsLabel(session.filterTitle(card))
            if let filter, case .list(let list) = filter.condition, let members {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: Tokens.space[2]) {
                        ForEach(members, id: \.self) { member in
                            let kept = list.exclude != list.values.contains(member)
                            Toggle(
                                isOn: Binding(
                                    get: { kept },
                                    set: { _ in
                                        session.toggleFilterMember(card, member, all: members)
                                    })
                            ) {
                                Text(label(member))
                                    .font(.ui(Tokens.FontSize.md))
                                    .foregroundStyle(Theme.ink1)
                                    .lineLimit(1)
                            }
                            .toggleStyle(.checkbox)
                        }
                    }
                }
                .scrollIndicators(.never)
            } else if let filter {
                Text(conditionText(filter.condition))
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink2)
            } else {
                Text("This filter is gone")
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(Tokens.space[5])
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        // The members only change with the data or another filter: fetch them once per key
        .task(id: state.memberKey(card)) { await state.loadMembers(card) }
    }

    private func label(_ member: Scalar) -> String { scalarText(member) }

    private func conditionText(_ condition: FilterCondition) -> String {
        switch condition {
        case .list(let list) where list.values.isEmpty: list.exclude ? "All values" : "No values"
        case .list(let list):
            (list.exclude ? "All but " : "Only ")
                + ListFormatter.localizedString(byJoining: list.values.map(scalarText))
        case .range: "A range of values"
        case .topN: "The top members by a measure"
        case .wildcard: "Matches a pattern"
        case .relativeDate: "A relative date"
        default: "A condition"
        }
    }
}

/// An image tile: the picture, fitted, filled or centred. An empty one offers to choose a file,
/// which goes into the workbook as a `data:` URL so the web app shows it too.
struct ImageTile: View {
    let state: DashboardState
    let nodeId: Id
    let image: ImageItem

    var body: some View {
        if let picture = loadImage(image.src.string) {
            let shown = Image(nsImage: picture)
            Group {
                switch image.fit {
                case .fit: shown.resizable().scaledToFit()
                case .fill: shown.resizable().scaledToFill()
                case .center: shown
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .accessibilityLabel("Image")
        } else {
            VStack(spacing: Tokens.space[4]) {
                Image(systemName: "photo")
                    .font(.system(size: 22, weight: .light))
                    .foregroundStyle(Theme.ink3)
                Button("Choose Image…") { chooseImage(state: state, nodeId: nodeId) }
                    .controlSize(.small)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// An image for a tile: a `data:` URL or a file URL. Other sources are not fetched.
func loadImage(_ source: String) -> NSImage? {
    if source.hasPrefix("data:"), let comma = source.firstIndex(of: ",") {
        let header = source[..<comma]
        guard header.hasSuffix(";base64"),
            let data = Data(base64Encoded: String(source[source.index(after: comma)...]))
        else { return nil }
        return NSImage(data: data)
    }
    if let url = URL(string: source), url.isFileURL { return NSImage(contentsOf: url) }
    return nil
}

/// The open panel for an image tile. Over 4 MB is refused: the picture travels in the workbook.
@MainActor func chooseImage(state: DashboardState, nodeId: Id) {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.png, .jpeg, .gif, .heic, .tiff]
    panel.allowsMultipleSelection = false
    guard panel.runModal() == .OK, let url = panel.url,
        let data = try? Data(contentsOf: url), data.count <= 4_000_000
    else { return }
    let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "image/png"
    state.setImage(nodeId, data: data, mimeType: type)
}

/// A tile whose content belongs to another issue, or has nothing to show yet
struct Placeholder: View {
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.space[4]) {
            Image(systemName: symbol)
                .font(.system(size: 12))
                .foregroundStyle(Theme.ink3)
            VStack(alignment: .leading, spacing: Tokens.space[1]) {
                Text(title)
                    .font(.ui(Tokens.FontSize.md, weight: .medium))
                    .foregroundStyle(Theme.ink1)
                Text(detail)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(Tokens.space[5])
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// A member or a value as a person reads it
func scalarText(_ value: Scalar) -> String {
    switch value {
    case .string(let text): text.string
    case .number(let number):
        number == number.rounded() && abs(number) < 1e15 ? String(Int(number)) : String(number)
    case .bool(let flag): flag ? "True" : "False"
    case .null: "Null"
    }
}
