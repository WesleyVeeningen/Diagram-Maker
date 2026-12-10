import AppKit
import DMCore
import DMDashboard
import DMSession
import DMSpec
import SwiftUI

/// The pane next to a dashboard (port of src/ui/dashboard/DashboardPane.tsx): sheets and objects
/// to drag onto it, whether new tiles are tiled or floating, the dashboard's size, and the
/// settings of the selected tile. Sections are split by hairlines, not boxed.
struct DashboardPane: View {
    let session: WorkbookSession
    let state: DashboardState
    let pointer: DashboardPointer

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    PaneSection(title: "Sheets", count: state.sheetEntries.count) {
                        entries(state.sheetEntries)
                    }
                    Rule()
                    PaneSection(title: "Objects") {
                        entries(state.objectEntries)
                        Picker("New tiles", selection: floatingBinding) {
                            Text("Tiled").tag(false)
                            Text("Floating").tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .padding(.top, Tokens.space[3])
                        Note("Hold Shift while dropping for the other one.")
                    }
                    Rule()
                    SizeSection(state: state)
                    if let zone = state.selectedZone {
                        Rule()
                        TileSettings(session: session, state: state, zone: zone)
                            .id(zone.nodeId)
                    }
                }
                .padding(.bottom, Tokens.space[6])
            }
            .scrollIndicators(.automatic)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(SidebarBackground())
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Dashboard")
    }

    private var floatingBinding: Binding<Bool> {
        Binding(get: { state.floatingByDefault }, set: { state.floatingByDefault = $0 })
    }

    private var header: some View {
        HStack(spacing: Tokens.space[3]) {
            Image(systemName: "rectangle.3.group")
                .font(.system(size: 12))
                .foregroundStyle(Theme.ink3)
            Text(state.dashboard?.name.string ?? "Dashboard")
                .font(.ui(Tokens.FontSize.md, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.space[5])
        .padding(.top, Tokens.space[5])
        .padding(.bottom, Tokens.space[4])
    }

    private func entries(_ entries: [PaneEntry]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(entries) { entry in
                PaneEntryRow(entry: entry, state: state, pointer: pointer)
            }
        }
    }
}

/// A caps heading and its contents
struct PaneSection<Content: View>: View {
    let title: String
    var count: Int?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            HStack(spacing: Tokens.space[3]) {
                CapsLabel(title)
                if let count {
                    Text("\(count)")
                        .font(.ui(Tokens.FontSize.xs))
                        .monospacedDigit()
                        .foregroundStyle(Theme.ink3)
                }
            }
            .padding(.horizontal, Tokens.space[2])
            content
        }
        .padding(.horizontal, Tokens.space[4])
        .padding(.vertical, Tokens.space[5])
    }
}

/// Small print under a control
struct Note: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.ui(Tokens.FontSize.xs))
            .foregroundStyle(Theme.ink3)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Tokens.space[2])
    }
}

/// A sheet or object: drag it onto the canvas, or double-click it (or press Return) to add it
/// after everything else. Feedback on press, so it feels held before it moves.
struct PaneEntryRow: View {
    let entry: PaneEntry
    let state: DashboardState
    let pointer: DashboardPointer
    @State private var hovered = false
    @GestureState private var pressed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let enabled = entry.item != nil
        HStack(spacing: Tokens.space[4]) {
            Image(systemName: entry.kind.symbol)
                .font(.system(size: 11))
                .frame(width: 14)
                .foregroundStyle(entry.kind == .sheet ? Theme.accentStrong : Theme.ink3)
            Text(entry.label)
                .font(.ui())
                .foregroundStyle(enabled ? Theme.ink1 : Theme.ink3)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.space[3])
        .frame(height: 26)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(pressed ? Theme.selected : hovered && enabled ? Theme.hover : .clear)
        )
        .scaleEffect(pressed && enabled ? 0.98 : 1)
        .animation(.easeOutToken(0.1), value: pressed)
        .contentShape(Rectangle())
        .onHover { hovered = $0 }
        .help(enabled ? "Drag onto the dashboard, or double-click to add" : entry.reason ?? "")
        .onTapGesture(count: 2) { add() }
        .simultaneousGesture(
            DragGesture(minimumDistance: 0).updating($pressed) { _, pressed, _ in pressed = true }
        )
        .dashboardDrag(
            entry.item.map { .new($0) }, label: entry.label, state: state, pointer: pointer,
            reduceMotion: reduceMotion
        )
        .focusable(enabled)
        .onKeyPress(.return) {
            add()
            return .handled
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(enabled ? "Adds it to the dashboard" : entry.reason ?? "")
        .accessibilityAction { add() }
    }

    private func add() {
        guard let item = entry.item else { return }
        withAnimation(landing(reduceMotion)) { _ = state.add(item, label: entry.label) }
    }
}

/// Fixed, automatic or range, the fixed presets and the pixel fields
struct SizeSection: View {
    let state: DashboardState

    private enum Mode: String, CaseIterable {
        case fixed = "Fixed"
        case automatic = "Automatic"
        case range = "Range"
    }

    var body: some View {
        let size = state.dashboard?.size ?? .automatic
        PaneSection(title: "Size") {
            Picker("Size", selection: modeBinding(size)) {
                ForEach(Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            switch size {
            case .fixed(let width, let height):
                Picker("Preset", selection: presetBinding(size)) {
                    ForEach(sizePresets, id: \.id) { preset in
                        Text("\(preset.name) (\(preset.width) × \(preset.height))")
                            .tag(preset.id)
                    }
                    if presetOf(size) == nil { Text("Custom").tag("custom") }
                }
                .labelsHidden()
                .controlSize(.small)
                HStack(spacing: Tokens.space[4]) {
                    PixelField(label: "W", value: width) {
                        state.setSize(.fixed(width: max(1, $0), height: height))
                    }
                    PixelField(label: "H", value: height) {
                        state.setSize(.fixed(width: width, height: max(1, $0)))
                    }
                }
                Note(describeSize(size))
            case .range(let minWidth, let minHeight, let maxWidth, let maxHeight):
                Grid(horizontalSpacing: Tokens.space[4], verticalSpacing: Tokens.space[3]) {
                    GridRow {
                        PixelField(label: "Min W", value: minWidth) {
                            state.setSize(
                                .range(
                                    minWidth: max(0, $0), minHeight: minHeight, maxWidth: maxWidth,
                                    maxHeight: maxHeight))
                        }
                        PixelField(label: "Max W", value: maxWidth) {
                            state.setSize(
                                .range(
                                    minWidth: minWidth, minHeight: minHeight, maxWidth: max(0, $0),
                                    maxHeight: maxHeight))
                        }
                    }
                    GridRow {
                        PixelField(label: "Min H", value: minHeight) {
                            state.setSize(
                                .range(
                                    minWidth: minWidth, minHeight: max(0, $0), maxWidth: maxWidth,
                                    maxHeight: maxHeight))
                        }
                        PixelField(label: "Max H", value: maxHeight) {
                            state.setSize(
                                .range(
                                    minWidth: minWidth, minHeight: minHeight, maxWidth: maxWidth,
                                    maxHeight: max(0, $0)))
                        }
                    }
                }
                Note(describeSize(size))
            case .automatic:
                if state.dashboard?.floating.isEmpty == false {
                    Note(
                        "Floating tiles keep their pixel position, so they can land elsewhere on other screens."
                    )
                } else {
                    Note("Fills the window it is shown in.")
                }
            }
        }
    }

    private func modeBinding(_ size: DashboardSize) -> Binding<Mode> {
        Binding(
            get: {
                switch size {
                case .fixed: .fixed
                case .automatic: .automatic
                case .range: .range
                }
            },
            set: { mode in
                switch mode {
                case .fixed: state.setSize(.fixed(width: 1280, height: 800))
                case .automatic: state.setSize(.automatic)
                case .range:
                    state.setSize(
                        .range(minWidth: 800, minHeight: 600, maxWidth: 1600, maxHeight: 1000))
                }
            })
    }

    private func presetBinding(_ size: DashboardSize) -> Binding<String> {
        Binding(
            get: { presetOf(size)?.id ?? "custom" },
            set: { id in
                guard let preset = sizePresets.first(where: { $0.id == id }) else { return }
                state.setSize(.fixed(width: preset.width, height: preset.height))
            })
    }
}

/// A whole-pixel number that commits on Return or when it loses focus, and follows outside
/// changes (undo, a drag) unless it is being typed in
struct PixelField: View {
    let label: String
    let value: Int
    let commit: (Int) -> Void
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: Tokens.space[3]) {
            Text(label)
                .font(.ui(Tokens.FontSize.xs, weight: .medium))
                .foregroundStyle(Theme.ink3)
                .fixedSize()
            TextField(label, text: $text)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .controlSize(.small)
                .monospacedDigit()
                .focused($focused)
                .onSubmit(apply)
                .onChange(of: focused) { _, isFocused in if !isFocused { apply() } }
        }
        .onChange(of: value, initial: true) { _, new in
            if !focused { text = String(new) }
        }
    }

    private func apply() {
        guard let number = Double(text.trimmingCharacters(in: .whitespaces)), number.isFinite,
            Int(number.rounded()) != value
        else {
            text = String(value)
            return
        }
        commit(Int(number.rounded()))
    }
}

/// The selected tile: tiled or floating, where a floating one is, its title, its text or image,
/// and removing it
struct TileSettings: View {
    let session: WorkbookSession
    let state: DashboardState
    let zone: SolvedZone
    @State private var text = ""

    var body: some View {
        let id = zone.nodeId
        let rect = zone.rect
        PaneSection(title: tileName(zone.item, session.workbook)) {
            Picker(
                "Layout",
                selection: Binding(
                    get: { zone.floating }, set: { state.setFloating(id, $0) })
            ) {
                Text("Tiled").tag(false)
                Text("Floating").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if zone.floating {
                Grid(horizontalSpacing: Tokens.space[4], verticalSpacing: Tokens.space[3]) {
                    GridRow {
                        PixelField(label: "X", value: Int(rect.x)) {
                            state.placeFloating(
                                id,
                                at: DMDashboard.Rect(
                                    x: Double($0), y: rect.y, width: rect.width, height: rect.height
                                ))
                        }
                        PixelField(label: "Y", value: Int(rect.y)) {
                            state.placeFloating(
                                id,
                                at: DMDashboard.Rect(
                                    x: rect.x, y: Double($0), width: rect.width, height: rect.height
                                ))
                        }
                    }
                    GridRow {
                        PixelField(label: "W", value: Int(rect.width)) {
                            state.placeFloating(
                                id,
                                at: DMDashboard.Rect(
                                    x: rect.x, y: rect.y, width: Double(max(1, $0)),
                                    height: rect.height))
                        }
                        PixelField(label: "H", value: Int(rect.height)) {
                            state.placeFloating(
                                id,
                                at: DMDashboard.Rect(
                                    x: rect.x, y: rect.y, width: rect.width,
                                    height: Double(max(1, $0))))
                        }
                    }
                }
                HStack(spacing: Tokens.space[3]) {
                    Button("Bring to Front") { state.bringToFront(id) }
                    Button("Send to Back") { state.sendToBack(id) }
                }
                .controlSize(.small)
            } else {
                Note(
                    "\(Int(rect.width)) × \(Int(rect.height)). Drag the seams between tiles to resize."
                )
            }

            switch zone.item {
            case .sheet(let sheet):
                Toggle(
                    "Show title",
                    isOn: Binding(get: { sheet.showTitle }, set: { state.setShowTitle(id, $0) })
                )
                .toggleStyle(.checkbox)
            case .text(let current):
                TextField("Text", text: $text, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(2...5)
                    .onChange(of: current, initial: true) { _, new in
                        if new.string != text { text = new.string }
                    }
                    .onChange(of: text) { _, new in
                        if new != current.string { state.setText(id, new) }
                    }
            case .image(let image):
                HStack(spacing: Tokens.space[3]) {
                    Button(image.src.isBlank ? "Choose Image…" : "Replace Image…") {
                        chooseImage(state: state, nodeId: id)
                    }
                    Picker(
                        "Fit",
                        selection: Binding(get: { image.fit }, set: { state.setImageFit(id, $0) })
                    ) {
                        Text("Fit").tag(ImageFit.fit)
                        Text("Fill").tag(ImageFit.fill)
                        Text("Centre").tag(ImageFit.center)
                    }
                    .labelsHidden()
                }
                .controlSize(.small)
            default:
                EmptyView()
            }

            Button(role: .destructive) {
                withoutAnimation { state.remove(id) }
            } label: {
                Label("Remove from Dashboard", systemImage: "xmark")
            }
            .controlSize(.small)
        }
    }
}
