import DMCore
import DMSpec
import SwiftUI

// What the Analytics pane puts over the shell (port of src/ui/analytics/AnalyticsLayer.tsx):
// the drop targets over the chart while an item is dragged, the ghost under the pointer, and
// the item dialogs.
//
// Motion. The panel appears a few times a session, so it fades in and scales up from 0.97,
// anchored at its top edge, in 150 ms on the strong ease-out; it leaves with a plain fade.
// With Reduce Motion it only fades. Picked from the keyboard it appears at once: keyboard
// actions never animate. A target answers the pointer with a colour change only, so the
// targets never move under the pointer. The ghost follows the pointer with no animation, so
// it never lags behind.

extension View {
    /// The chart area, where the drop panel goes while an analytics item is dragged
    func analyticsDropArea(_ analytics: AnalyticsModel) -> some View {
        onGeometryChange(for: CGRect.self) {
            $0.frame(in: .shell)
        } action: { frame in
            analytics.dropArea = frame
        }
    }
}

/// The overlay over the whole shell. Its origin is the shell's, so frames measured in its own
/// coordinate space compare with pointer locations in `.shell`.
struct AnalyticsDragLayer: View {
    @Bindable var analytics: AnalyticsModel

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    nonisolated static let space = "dm-analytics-layer"

    var body: some View {
        let area = analytics.dropArea
        ZStack(alignment: .topLeading) {
            if let drag = analytics.drag, !area.isEmpty {
                AnalyticsDropPanel(
                    drag: drag, reduceMotion: reduceMotion,
                    drop: { analytics.drop(on: $0) }, cancel: { analytics.cancel() },
                    report: { target, frame in analytics.setFrame(frame, for: target) }
                )
                .frame(width: area.width, height: area.height)
                .offset(x: area.minX, y: area.minY)
            }
            if let drag = analytics.drag, drag.mode == .pointer {
                AnalyticsGhost(item: drag.item, isOver: drag.over != nil)
                    .offset(x: drag.location.x + 12, y: drag.location.y + 10)
                    .allowsHitTesting(false)
                    .transition(.identity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .coordinateSpace(.named(Self.space))
        .animation(
            analytics.lastMode == .keyboard ? nil : .easeOutToken(Tokens.Duration.fast),
            value: analytics.drag != nil
        )
        .sheet(item: $analytics.editing) { editing in
            AnalyticsDialogHost(analytics: analytics, editing: editing)
        }
    }
}

/// The scrim over the chart and the card of targets on it
struct AnalyticsDropPanel: View {
    let drag: AnalyticsModel.Drag
    let reduceMotion: Bool
    let drop: (AnalyticsDropTarget) -> Void
    let cancel: () -> Void
    let report: (AnalyticsDropTarget, CGRect?) -> Void

    var body: some View {
        ZStack(alignment: .top) {
            Theme.canvas.opacity(0.7)
                .contentShape(Rectangle())
                .onTapGesture { cancel() }
                // A pointer drag ends where the pointer is let go, not here
                .allowsHitTesting(drag.mode == .keyboard)
                .transition(.opacity)
            AnalyticsTargetCard(
                item: drag.item, offers: drag.offers, over: drag.over, mode: drag.mode,
                drop: drop, cancel: cancel, report: report
            )
            .padding(.horizontal, Tokens.space[6])
            .padding(.top, Tokens.space[7])
            .transition(
                .asymmetric(
                    insertion: reduceMotion
                        ? .opacity : .opacity.combined(with: .scale(scale: 0.97, anchor: .top)),
                    removal: .opacity))
        }
    }
}

/// "Add Average Line": one row of Table / Pane / Cell per measure axis, or a row of models or
/// totals. Disabled targets say why.
struct AnalyticsTargetCard: View {
    let item: PaletteItem
    let offers: [DropOffer]
    let over: AnalyticsDropTarget?
    let mode: AnalyticsModel.Mode
    let drop: (AnalyticsDropTarget) -> Void
    let cancel: () -> Void
    var report: (AnalyticsDropTarget, CGRect?) -> Void = { _, _ in }

    static let width: CGFloat = 420

    @FocusState private var focus: AnalyticsDropTarget?

    /// The one reason every target shares, said once under them instead of on each
    private var sharedReason: String? {
        let reasons = Set(offers.map(\.disabled))
        guard reasons.count == 1, let reason = reasons.first else { return nil }
        return reason
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[5]) {
            HStack(alignment: .firstTextBaseline, spacing: Tokens.space[4]) {
                Text("Add \(item.label)")
                    .font(.ui(Tokens.FontSize.sm, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                Spacer(minLength: 0)
                Text("Esc to cancel")
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
            }
            if offers.isEmpty {
                Text(
                    item.targets == .axis
                        ? "Put a measure on Rows or Columns to draw this against its axis."
                        : "Nothing in this view takes it."
                )
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
            } else if item.targets == .axis {
                axisGrid
            } else {
                // Equal heights, whether or not a target says why it is off
                let reasons = sharedReason == nil && offers.contains { $0.disabled != nil }
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 104), spacing: Tokens.space[3])],
                    spacing: Tokens.space[3]
                ) {
                    ForEach(offers) { offer in
                        target(offer, showsReason: sharedReason == nil, tall: reasons)
                    }
                }
                if let sharedReason {
                    Text(sharedReason)
                        .font(.ui(Tokens.FontSize.xs))
                        .foregroundStyle(Theme.ink3)
                }
            }
        }
        .padding(.horizontal, Tokens.space[6])
        .padding(.top, Tokens.space[5])
        .padding(.bottom, Tokens.space[6])
        .frame(maxWidth: Self.width)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                .fill(Theme.raised)
                .shadow(color: .black.opacity(0.14), radius: 16, y: 6)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                .strokeBorder(Theme.rule)
        )
        .onKeyPress(.escape) {
            cancel()
            return .handled
        }
        .onExitCommand(perform: cancel)
        .task {
            guard mode == .keyboard else { return }
            focus = offers.first { $0.disabled == nil }?.target
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Add \(item.label)")
        .accessibilityAddTraits(.isModal)
    }

    private var axisGrid: some View {
        let groups = offers.reduce(into: [(String, [DropOffer])]()) { groups, offer in
            let caption = offer.group ?? ""
            if let index = groups.firstIndex(where: { $0.0 == caption }) {
                groups[index].1.append(offer)
            } else {
                groups.append((caption, [offer]))
            }
        }
        return Grid(horizontalSpacing: Tokens.space[3], verticalSpacing: Tokens.space[3]) {
            ForEach(groups, id: \.0) { caption, list in
                GridRow {
                    Text(caption)
                        .font(.ui(Tokens.FontSize.xs, weight: .medium))
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(maxWidth: 140, alignment: .leading)
                        .gridColumnAlignment(.leading)
                    ForEach(list) { offer in target(offer, showsReason: true) }
                }
            }
        }
    }

    private func target(_ offer: DropOffer, showsReason: Bool, tall: Bool = false) -> some View {
        AnalyticsTargetView(
            offer: offer, isActive: over == offer.target || focus == offer.target,
            showsReason: showsReason, tall: tall
        )
        .onGeometryChange(for: CGRect.self) {
            $0.frame(in: .named(AnalyticsDragLayer.space))
        } action: { frame in
            report(offer.target, frame)
        }
        .onDisappear { report(offer.target, nil) }
        .focusable(offer.disabled == nil)
        .focusEffectDisabled()
        .focused($focus, equals: offer.target)
        .onKeyPress(keys: [.return, .space]) { _ in
            drop(offer.target)
            return .handled
        }
        .onTapGesture { if offer.disabled == nil { drop(offer.target) } }
        .accessibilityAction { if offer.disabled == nil { drop(offer.target) } }
    }
}

/// One target: dashed while waiting, solid accent under the pointer or focus
struct AnalyticsTargetView: View {
    let offer: DropOffer
    let isActive: Bool
    var showsReason = true
    /// Room for a reason under the label, so a row of targets lines up
    var tall = false

    var body: some View {
        let disabled = offer.disabled != nil
        let shape = RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
        VStack(spacing: Tokens.space[1]) {
            Text(offer.label)
                .font(.ui(Tokens.FontSize.sm))
            if showsReason, let reason = offer.disabled {
                Text(reason)
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(isActive ? Theme.accentInk : disabled ? Theme.ink3 : Theme.ink2)
        .padding(.horizontal, Tokens.space[3])
        .padding(.vertical, Tokens.space[3])
        .frame(maxWidth: .infinity, minHeight: tall ? 76 : 44)
        .background(shape.fill(isActive ? Theme.accentWash : disabled ? .clear : Theme.canvas))
        .overlay(
            shape.strokeBorder(
                isActive ? Theme.accentStrong : disabled ? Theme.rule : Theme.ruleStrong,
                style: StrokeStyle(lineWidth: 1, dash: isActive || disabled ? [] : [3, 2]))
        )
        .contentShape(shape)
        .animation(.easeOutToken(Tokens.Duration.fast), value: isActive)
        .help(offer.disabled ?? "")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([offer.group, offer.label].compactMap(\.self).joined(separator: ", "))
        .accessibilityValue(offer.disabled ?? "")
        .accessibilityAddTraits(.isButton)
    }
}

/// The label that follows the pointer
struct AnalyticsGhost: View {
    let item: PaletteItem
    let isOver: Bool

    var body: some View {
        HStack(spacing: Tokens.space[3]) {
            AnalyticsGlyph(item.key, size: 14)
                .foregroundStyle(Theme.ink3)
            Text(item.label)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink1)
                .fixedSize()
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: Tokens.Layout.pillHeight)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                .fill(Theme.raised)
                .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                .strokeBorder(isOver ? Theme.accent : Theme.ruleStrong)
        )
        .accessibilityHidden(true)
    }
}
