import AppKit
import DMCore
import DMSession
import DMShowMe
import DMSpec
import SwiftUI

// Show Me (port of src/ui/marks/ShowMe.tsx): a toolbar button that opens every chart type for
// the fields in the view. Charts the fields can't make stay in the grid, dimmed, and say what
// they need. Picking one rebuilds the sheet as one undo step.
//
// The popover is the system's, so its chrome and its arrival are AppKit's: it grows out of the
// toolbar button (origin-aware by construction). Opened from the keyboard, or with Reduce Motion
// on, it appears without animation. Inside, only a tile press moves: 0.97 on pointer-down, back on
// release, 100 ms ease-out. Hover and keyboard focus change colour at once.

/// Tiles per row: arrow keys move by this much up and down
private let columns = 4

/// What the footer says about a chart
func describeChart(_ suggestion: Suggestion) -> String {
    guard suggestion.enabled else { return "\(suggestion.label): \(suggestion.reason)" }
    let best = suggestion.isBest ? " Best pick for these fields." : ""
    return "\(suggestion.label): \(suggestion.reason).\(best)"
}

/// The suggestions in panel order: a chart never moves when the view changes
func panelOrder(_ suggestions: [Suggestion]) -> [Suggestion] {
    let order = Dictionary(uniqueKeysWithValues: charts.enumerated().map { ($1.id, $0) })
    return suggestions.sorted { order[$0.chart, default: 0] < order[$1.chart, default: 0] }
}

struct ShowMePanel: View {
    let sheet: Sheet
    let dataSource: DataSource
    let apply: (Suggestion) -> Void
    let close: () -> Void

    /// The tile under the pointer or with keyboard focus, for the footer
    @State private var pointed: ChartId?
    @FocusState private var focused: ChartId?

    var body: some View {
        // The fields in the view are the selection: the data pane has no field selection yet
        let suggestions = suggest([], sheet, dataSource.fields)
        let ordered = panelOrder(suggestions)
        let best = suggestions.first { $0.isBest }
        let shown = ordered.first { $0.chart == pointed } ?? best

        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: Tokens.space[3]) {
                CapsLabel("Show Me")
                Text("for the fields in the view")
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, Tokens.space[2])
            .padding(.bottom, Tokens.space[4])

            Grid(horizontalSpacing: Tokens.space[1], verticalSpacing: Tokens.space[1]) {
                ForEach(0..<(ordered.count + columns - 1) / columns, id: \.self) { row in
                    GridRow {
                        ForEach(
                            ordered[(row * columns)..<min(ordered.count, (row + 1) * columns)],
                            id: \.chart
                        ) {
                            suggestion in
                            tile(suggestion, isBest: suggestion.chart == best?.chart)
                        }
                    }
                }
            }
            .onHover { if !$0 { pointed = nil } }
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow]) { press in
                move(press.key, in: ordered)
                return .handled
            }

            Text(shown.map(describeChart) ?? "Put fields on the shelves to see what they make.")
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink2)
                .lineLimit(2, reservesSpace: true)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Tokens.space[4])
                .padding(.horizontal, Tokens.space[2])
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .top) { Rule() }
                .padding(.top, Tokens.space[4])
                .accessibilityAddTraits(.updatesFrequently)
        }
        .padding(Tokens.space[5])
        .frame(width: 344)
        .onAppear { focused = (best ?? ordered.first)?.chart }
        .onChange(of: focused) { _, chart in if let chart { pointed = chart } }
        .onExitCommand(perform: close)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Show Me")
    }

    private func tile(_ suggestion: Suggestion, isBest: Bool) -> some View {
        Button {
            if suggestion.enabled { apply(suggestion) }
        } label: {
            VStack(spacing: Tokens.space[2]) {
                Glyph(drawing: suggestion.chart.glyph, size: 20)
                Text(suggestion.label)
                    .font(.ui(Tokens.FontSize.xs))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, minHeight: 62)
        }
        .buttonStyle(
            ShowMeTileStyle(
                enabled: suggestion.enabled, isBest: isBest, isFocused: focused == suggestion.chart,
                isPointed: pointed == suggestion.chart)
        )
        .focusable()
        .focused($focused, equals: suggestion.chart)
        .onHover { if $0 { pointed = suggestion.chart } }
        .accessibilityLabel(suggestion.label)
        .accessibilityHint(suggestion.enabled ? (isBest ? "Best pick" : "") : suggestion.reason)
        .accessibilityAddTraits(isBest ? [.isSelected] : [])
    }

    private func move(_ key: KeyEquivalent, in ordered: [Suggestion]) {
        let at = ordered.firstIndex { $0.chart == focused } ?? 0
        let step =
            switch key {
            case .rightArrow: 1
            case .leftArrow: -1
            case .downArrow: columns
            default: -columns
            }
        focused = ordered[min(ordered.count - 1, max(0, at + step))].chart
    }
}

/// A Show Me tile: the best pick sits on the accent wash with a hairline; a disabled chart is
/// dimmed and doesn't press
struct ShowMeTileStyle: ButtonStyle {
    let enabled: Bool
    let isBest: Bool
    let isFocused: Bool
    let isPointed: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed && enabled && !reduceMotion
        configuration.label
            .padding(.horizontal, Tokens.space[2])
            .padding(.vertical, Tokens.space[3])
            .foregroundStyle(
                isBest
                    ? Theme.accentInk : enabled ? (isPointed ? Theme.ink1 : Theme.ink2) : Theme.ink3
            )
            .background(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .fill(isBest ? Theme.accentWash : (isPointed && enabled ? Theme.hover : .clear))
            )
            .overlay {
                if isBest {
                    RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                        .strokeBorder(Theme.accentStrong, lineWidth: 1)
                }
            }
            .focusRing(isFocused, radius: Tokens.Radius.control)
            .opacity(enabled ? 1 : 0.5)
            .contentShape(Rectangle())
            .scaleEffect(pressed ? 0.97 : 1)
            // Press feedback on pointer-down, released just as fast
            .animation(.easeOutToken(0.1), value: pressed)
    }
}

/// The toolbar's Show Me popover. Owned by the window, so a second click closes it.
@MainActor
final class ShowMePopover: NSObject, NSPopoverDelegate {
    private var popover: NSPopover?

    var isShown: Bool { popover?.isShown ?? false }

    /// Open under the toolbar item, or close when open
    func toggle(from item: NSToolbarItem, session: any ShellSession) {
        if let popover, popover.isShown {
            popover.performClose(nil)
            return
        }
        guard let sheet = session.activeSheet, let dataSource = session.activeDataSource else {
            NSSound.beep()
            return
        }
        let popover = NSPopover()
        popover.behavior = .transient
        popover.delegate = self
        // From the keyboard it just appears; Reduce Motion too
        let fromKeyboard = NSApp.currentEvent?.type == .keyDown
        popover.animates =
            !fromKeyboard && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        popover.contentViewController = NSHostingController(
            rootView: ShowMePanel(
                sheet: sheet, dataSource: dataSource,
                apply: { [weak popover] suggestion in
                    session.dispatch(showMeCommand(sheetId: sheet.id, suggestion: suggestion))
                    popover?.performClose(nil)
                },
                close: { [weak popover] in popover?.performClose(nil) }
            )
            .font(.ui()))
        self.popover = popover
        popover.show(relativeTo: item)
    }

    func popoverDidClose(_ notification: Notification) {
        popover = nil
    }
}
