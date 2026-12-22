import AppKit
import DMCore
import DMDashboard
import DMSession
import DMSpec
import SwiftUI

/// The dashboard on screen (port of src/ui/dashboard/DashboardEditor.tsx): the dashboard pane
/// where the data pane is, the canvas in the work area with the tabs under it, and the chip that
/// follows a drag above both.
///
/// The views only turn gestures into calls on `DashboardState`; the plan, the drop and every edit
/// are made there, so the headless tests make the same calls without a mouse.
public struct DashboardEditorView: View {
    let session: WorkbookSession
    let state: DashboardState
    @Binding var pane: PaneSize
    @State private var pointer = DashboardPointer()

    public init(session: WorkbookSession, dashboardId: Id, pane: Binding<PaneSize>) {
        self.session = session
        self.state = session.dashboardState(for: dashboardId)
        self._pane = pane
    }

    public var body: some View {
        HStack(spacing: 0) {
            if !pane.isCollapsed {
                DashboardPane(session: session, state: state, pointer: pointer)
                    .frame(width: pane.width)
                    .transition(.move(edge: .leading).combined(with: .opacity))
            }
            PaneDivider(pane: $pane)
            VStack(spacing: 0) {
                DashboardCanvasView(session: session, state: state, pointer: pointer)
                SheetTabs(session: session)
            }
        }
        .coordinateSpace(.dashboard)
        .overlay(alignment: .topLeading) {
            if let location = pointer.location, let drag = state.drag {
                DragChip(label: drag.label, kind: chipKind(drag.subject), shift: drag.shift)
                    .offset(x: location.x + 12, y: location.y + 12)
                    .allowsHitTesting(false)
            }
        }
        // Shift flips tiled and floating while the pointer rests
        .onModifierKeysChanged(mask: .shift) { _, keys in
            guard let drag = state.drag else { return }
            state.moveDrag(to: drag.point, shift: keys.contains(.shift))
        }
        .font(.ui())
    }

    private func chipKind(_ subject: DropSubject) -> PaneEntryKind {
        switch subject {
        case .new(.sheet), .move: .sheet
        case .new(.text): .text
        case .new(.image): .image
        case .new(.legend): .legend
        case .new(.filterCard): .filter
        case .new: .blank
        }
    }
}

extension CoordinateSpaceProtocol where Self == NamedCoordinateSpace {
    /// The dashboard editor's own space: the pane, the canvas and the chip share it
    nonisolated static var dashboard: NamedCoordinateSpace { .named("dashboard-editor") }
}

/// The pointer during a drag onto the canvas, in the editor's space, and where the canvas is in
/// it. View state only: what is dragged and where it lands live in `DashboardState`.
@Observable
final class DashboardPointer {
    /// Where the chip is drawn, while a sheet, object or tiled tile is dragged
    var location: CGPoint?
    /// The canvas's top left corner in the editor's space, scrolling included
    var canvasOrigin: CGPoint = .zero
    /// The part of the editor the canvas is seen through
    var stage: CGRect = .zero
    /// Escape ended this drag: ignore the gesture until it ends
    @ObservationIgnored private(set) var cancelled = false
    @ObservationIgnored private var monitor: Any?

    /// The canvas point under `location`, or nil when the pointer is not over the visible canvas
    func canvasPoint(_ location: CGPoint, canvas: DMDashboard.Size) -> DMDashboard.Point? {
        guard stage.contains(location) else { return nil }
        let point = DMDashboard.Point(
            x: location.x - canvasOrigin.x, y: location.y - canvasOrigin.y)
        return DMDashboard.Rect(size: canvas).contains(point) ? point : nil
    }

    /// Escape cancels whatever the pointer is doing (dashboards-sharing.md: a drag can always be
    /// abandoned). A local monitor, so it works whichever view has focus.
    func watchEscape(_ onEscape: @escaping @MainActor () -> Void) {
        guard monitor == nil else { return }
        cancelled = false
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard event.keyCode == 53 else { return event }
            MainActor.assumeIsolated {
                self?.cancelled = true
                self?.location = nil
                self?.stopWatching()
                onEscape()
            }
            return nil
        }
    }

    func stopWatching() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    /// The gesture ended: true when it was cancelled on the way and must not do anything
    func finish() -> Bool {
        let wasCancelled = cancelled
        cancelled = false
        location = nil
        stopWatching()
        return wasCancelled
    }
}

/// The motion of tiles landing after a drop or a release: critically damped, no bounce, from
/// where they are (architecture §9). Reduce Motion lands them at once.
func landing(_ reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .spring(response: Tokens.settleResponse, dampingFraction: 1)
}

extension View {
    /// Drag a pane entry or a tiled tile onto the canvas: a chip follows the pointer 1:1, the
    /// drop indicator shows the exact rectangle the tile will take, and release drops it there.
    /// A press that moves less than 4 points stays a click or double-click.
    func dashboardDrag(
        _ subject: DropSubject?, label: String, state: DashboardState, pointer: DashboardPointer,
        reduceMotion: Bool
    ) -> some View {
        gesture(
            DragGesture(minimumDistance: 4, coordinateSpace: .dashboard)
                .onChanged { value in
                    guard let subject, !pointer.cancelled else { return }
                    if state.drag == nil {
                        state.beginDrag(subject, label: label)
                        pointer.watchEscape { state.cancelDrag() }
                    }
                    pointer.location = value.location
                    let point = pointer.canvasPoint(value.location, canvas: state.layout.canvas)
                    withoutAnimation {
                        state.moveDrag(to: point, shift: NSEvent.modifierFlags.contains(.shift))
                    }
                }
                .onEnded { _ in
                    guard subject != nil, !pointer.finish() else { return }
                    withAnimation(landing(reduceMotion)) { _ = state.endDrag() }
                },
            isEnabled: subject != nil)
    }
}

/// The chip under the pointer while something is dragged: an icon and its name, and "Shift" when
/// the drop will be the other kind (floating instead of tiled, or back)
struct DragChip: View {
    let label: String
    let kind: PaneEntryKind
    let shift: Bool

    var body: some View {
        HStack(spacing: Tokens.space[3]) {
            Image(systemName: kind.symbol)
                .font(.system(size: 11))
                .foregroundStyle(Theme.ink2)
            Text(label)
                .font(.ui(Tokens.FontSize.md, weight: .medium))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
            if shift {
                Text("Shift")
                    .font(.ui(Tokens.FontSize.xs, weight: .semibold))
                    .foregroundStyle(Theme.accentInk)
                    .padding(.horizontal, Tokens.space[2])
                    .background(Capsule().fill(Theme.accentWash))
            }
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: 26)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(Theme.raised)
                .shadow(color: .black.opacity(0.16), radius: 8, y: 3)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .strokeBorder(Theme.ruleStrong, lineWidth: 1)
        )
        .fixedSize()
        .accessibilityHidden(true)
    }
}

extension PaneEntryKind {
    /// The SF Symbol for an entry and its chip
    var symbol: String {
        switch self {
        case .sheet: "chart.bar"
        case .text: "textformat"
        case .image: "photo"
        case .blank: "square.dashed"
        case .legend: "paintpalette"
        case .filter: "line.3.horizontal.decrease"
        }
    }
}
