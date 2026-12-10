import AppKit
import DMCore
import DMDashboard
import DMSession
import DMSpec
import SwiftUI

/// The dashboard canvas (port of src/ui/dashboard/DashboardCanvas.tsx): tiles where the layout
/// engine puts them, a seam between tiled neighbours, handles on the selected floating tile, and
/// the drop indicator while something is dragged over it.
///
/// Direct manipulation: a seam, a floating tile and its handles follow the pointer 1:1 as a
/// draft, with no animation, and release commits one undo step. Escape puts everything back.
struct DashboardCanvasView: View {
    let session: WorkbookSession
    let state: DashboardState
    let pointer: DashboardPointer
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Space around the canvas inside the work area
    static let stagePadding = Tokens.space[7]

    var body: some View {
        GeometryReader { proxy in
            ScrollView([.horizontal, .vertical]) {
                canvas
                    .padding(Self.stagePadding)
                    // Centred when smaller than the work area, scrolled when larger
                    .frame(minWidth: proxy.size.width, minHeight: proxy.size.height)
            }
            .scrollIndicators(.automatic)
            .onChange(of: proxy.size, initial: true) { _, size in
                let inner = DMDashboard.Size(
                    width: max(0, size.width - Self.stagePadding * 2),
                    height: max(0, size.height - Self.stagePadding * 2))
                if state.viewport != inner { withoutAnimation { state.viewport = inner } }
            }
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .dashboard)
            } action: {
                pointer.stage = $0
            }
        }
        .background(Theme.app)
        .contentShape(Rectangle())
        .onTapGesture { state.selectedId = nil }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(state.dashboard?.name.string ?? "Dashboard")
    }

    private var canvas: some View {
        let layout = state.layout
        let selected = state.selectedZone
        let plan = state.plan
        return ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                .fill(Theme.canvas)
                .overlay(
                    RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                        .strokeBorder(Theme.rule, lineWidth: 1)
                )
                .contentShape(Rectangle())
                .onTapGesture { state.selectedId = nil }

            if state.isEmpty && state.drag == nil {
                EmptyDashboardPrompt()
                    .frame(width: layout.canvas.width, height: layout.canvas.height)
                    .transition(.opacity.animation(.easeOutToken()))
            }

            ForEach(layout.zones, id: \.nodeId) { zone in
                TileView(
                    session: session, state: state, pointer: pointer, zone: zone,
                    isSelected: zone.nodeId == selected?.nodeId,
                    dropEdge: plan?.target?.nodeId == zone.nodeId ? plan?.target?.edge : nil
                )
                .frame(width: zone.rect.width, height: zone.rect.height)
                .offset(x: zone.rect.x, y: zone.rect.y)
                .zIndex(zone.floating ? 10 + Double(zone.z) : 1)
                .transition(.opacity.animation(.easeOutToken()))
            }

            ForEach(state.splitters) { splitter in
                SplitHandle(state: state, pointer: pointer, splitter: splitter)
                    .frame(width: splitter.rect.width, height: splitter.rect.height)
                    .offset(x: splitter.rect.x, y: splitter.rect.y)
                    .zIndex(splitter.floating ? 10.5 + Double(splitter.z) : 5)
            }

            if let selected, selected.floating {
                FloatingFrame(state: state, pointer: pointer, zone: selected)
                    .frame(width: selected.rect.width, height: selected.rect.height)
                    .offset(x: selected.rect.x, y: selected.rect.y)
                    .zIndex(100)
            }

            DropIndicator(plan: plan, reduceMotion: reduceMotion)
                .zIndex(200)
        }
        .frame(width: layout.canvas.width, height: layout.canvas.height, alignment: .topLeading)
        .onGeometryChange(for: CGPoint.self) {
            $0.frame(in: .dashboard).origin
        } action: {
            pointer.canvasOrigin = $0
        }
    }
}

/// An empty dashboard says how to start
struct EmptyDashboardPrompt: View {
    var body: some View {
        VStack(spacing: Tokens.space[3]) {
            Image(systemName: "rectangle.3.group")
                .font(.system(size: 28, weight: .light))
                .foregroundStyle(Theme.ink3)
                .padding(.bottom, Tokens.space[2])
            Text("Drag sheets here")
                .font(.ui(Tokens.FontSize.xxl, weight: .medium))
                .tracking(-0.2)
                .foregroundStyle(Theme.ink1)
            Text("Drop a sheet from the left to start. Hold Shift to float it.")
                .font(.ui(Tokens.FontSize.md))
                .foregroundStyle(Theme.ink2)
        }
        .multilineTextAlignment(.center)
        .allowsHitTesting(false)
    }
}

/// The seam between two tiled neighbours. It lights up under the pointer and while it is held,
/// and the seam stays under the pointer as it moves: the neighbours resize as a draft.
struct SplitHandle: View {
    let state: DashboardState
    let pointer: DashboardPointer
    let splitter: Splitter
    @State private var hovered = false
    @State private var held: Splitter?

    var body: some View {
        let lit = hovered || held != nil
        Color.clear
            .contentShape(Rectangle())
            .overlay {
                Capsule()
                    .fill(Theme.accentStrong)
                    .frame(
                        width: splitter.horizontal ? 2 : nil, height: splitter.horizontal ? nil : 2
                    )
                    .padding(splitter.horizontal ? .vertical : .horizontal, Tokens.space[4])
                    .opacity(lit ? 1 : 0)
                    // A hover is seen hundreds of times: a quick fade, no movement
                    .animation(.easeOutToken(0.12), value: lit)
            }
            .pointerStyle(splitter.horizontal ? .columnResize : .rowResize)
            .onHover { hovered = $0 }
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .dashboard)
                    .onChanged { value in
                        guard !pointer.cancelled else { return }
                        let start = held ?? splitter
                        if held == nil {
                            held = splitter
                            pointer.watchEscape { [state] in state.endSplit(start, by: nil) }
                        }
                        withoutAnimation { state.dragSplit(start, by: along(value.translation)) }
                    }
                    .onEnded { value in
                        let start = held ?? splitter
                        held = nil
                        guard !pointer.finish() else { return }
                        withoutAnimation { state.endSplit(start, by: along(value.translation)) }
                    }
            )
            .accessibilityHidden(true)
    }

    private func along(_ translation: CGSize) -> Double {
        splitter.horizontal ? translation.width : translation.height
    }
}

/// The frame round the selected floating tile, with a handle on each side and corner
struct FloatingFrame: View {
    let state: DashboardState
    let pointer: DashboardPointer
    let zone: SolvedZone

    var body: some View {
        GeometryReader { proxy in
            ForEach(ResizeHandle.allCases, id: \.self) { handle in
                HandleKnob(state: state, pointer: pointer, zone: zone, handle: handle)
                    .position(handle.anchor(in: proxy.size))
            }
        }
    }
}

struct HandleKnob: View {
    let state: DashboardState
    let pointer: DashboardPointer
    let zone: SolvedZone
    let handle: ResizeHandle
    @State private var start: DMDashboard.Rect?

    var body: some View {
        RoundedRectangle(cornerRadius: 3, style: .continuous)
            .fill(Theme.canvas)
            .overlay(
                RoundedRectangle(cornerRadius: 3, style: .continuous)
                    .strokeBorder(Theme.accentStrong, lineWidth: 1.5)
            )
            .frame(width: 9, height: 9)
            // A bigger target than it looks
            .padding(5)
            .contentShape(Rectangle())
            .pointerStyle(handle.pointerStyle)
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .dashboard)
                    .onChanged { value in
                        guard !pointer.cancelled else { return }
                        let from = start ?? zone.rect
                        if start == nil {
                            start = from
                            pointer.watchEscape { [state, handle, zone] in
                                state.endHandle(handle, of: zone.nodeId, from: from, by: nil)
                            }
                        }
                        withoutAnimation {
                            state.dragHandle(
                                handle, of: zone.nodeId, from: from, by: point(value.translation))
                        }
                    }
                    .onEnded { value in
                        let from = start ?? zone.rect
                        start = nil
                        guard !pointer.finish() else { return }
                        withoutAnimation {
                            state.endHandle(
                                handle, of: zone.nodeId, from: from, by: point(value.translation))
                        }
                    }
            )
            .accessibilityHidden(true)
    }
}

func point(_ translation: CGSize) -> DMDashboard.Point {
    DMDashboard.Point(x: translation.width, y: translation.height)
}

extension ResizeHandle {
    func anchor(in size: CGSize) -> CGPoint {
        let name = rawValue
        let x = name.contains("w") ? 0 : name.contains("e") ? size.width : size.width / 2
        let y = name.contains("n") ? 0 : name.contains("s") ? size.height : size.height / 2
        return CGPoint(x: x, y: y)
    }

    var pointerStyle: PointerStyle {
        switch self {
        case .n: .frameResize(position: .top)
        case .s: .frameResize(position: .bottom)
        case .e: .frameResize(position: .trailing)
        case .w: .frameResize(position: .leading)
        case .ne: .frameResize(position: .topTrailing)
        case .nw: .frameResize(position: .topLeading)
        case .se: .frameResize(position: .bottomTrailing)
        case .sw: .frameResize(position: .bottomLeading)
        }
    }
}

/// Where the dragged tile will land: the exact rectangle, inset like the tile cards so the wash
/// lines up with where the card will be. One shape that glides between targets instead of
/// jumping, fading in where it first appears and out when the drag leaves.
struct DropIndicator: View {
    let plan: DropPlan?
    let reduceMotion: Bool
    /// Kept while fading out, so the wash leaves from where it was
    @State private var shown: DropPlan?

    var body: some View {
        let current = plan ?? shown
        ZStack(alignment: .topLeading) {
            if let current {
                let rect = current.rect.inset(by: TileView.inset)
                RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                    .fill(Theme.accent.opacity(current.target == nil ? 0.16 : 0.24))
                    .overlay(
                        RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                            .strokeBorder(Theme.accentStrong.opacity(0.6), lineWidth: 1)
                    )
                    .frame(width: rect.width, height: rect.height)
                    .offset(x: rect.x, y: rect.y)
            }
        }
        .opacity(plan == nil ? 0 : 1)
        .animation(.easeOutToken(0.12), value: plan == nil)
        // Between targets, a short glide with no overshoot. Reduce Motion swaps it.
        .animation(
            reduceMotion ? nil : .spring(response: 0.18, dampingFraction: 1), value: current?.rect
        )
        .onChange(of: plan) { _, next in if let next { shown = next } }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension DMDashboard.Rect {
    func inset(by amount: Double) -> DMDashboard.Rect {
        DMDashboard.Rect(
            x: x + amount, y: y + amount, width: max(0, width - amount * 2),
            height: max(0, height - amount * 2))
    }
}
