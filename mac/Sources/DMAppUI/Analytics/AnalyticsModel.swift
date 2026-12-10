import AppKit
import DMCore
import DMSession
import DMSpec
import Observation
import SwiftUI

/// The Analytics pane's state in one window (port of src/ui/analytics/uiState.ts and drop.ts):
/// which tab the left pane shows, the palette entry being dragged and the target under it, and
/// which dialog is open. Never in the workbook or the undo history.
///
/// The pane (where a drag starts) and the drop panel over the chart (where it ends) live in
/// different parts of the shell, so they meet here. This drag is its own and not the pill
/// drag's: the shelves' drop rules never see an analytics item.
@Observable
final class AnalyticsModel {
    enum Tab: String, CaseIterable, Hashable {
        case data = "Data"
        case analytics = "Analytics"
    }

    enum Mode: Hashable {
        /// Follows the pointer; the target under it is the one dropped on
        case pointer
        /// Picked with Return or Space: focus moves to the targets
        case keyboard
    }

    struct Drag: Hashable {
        var item: PaletteItem
        var mode: Mode
        /// The pointer, in the shell's coordinate space
        var location: CGPoint = .zero
        /// The enabled target under the pointer
        var over: AnalyticsDropTarget?
        /// What this view offers, worked out when the drag started
        var context: DropContext
        var offers: [DropOffer]
    }

    enum Editing: Hashable, Identifiable {
        case item(Id)
        case totals

        var id: Self { self }
    }

    let session: any ShellSession
    var tab: Tab = .data
    private(set) var drag: Drag?
    /// How the last drag started, so the panel leaves the way it came: at once from the keyboard
    private(set) var lastMode: Mode = .pointer
    /// The dialog on screen
    var editing: Editing?
    /// The chart area in the shell's coordinate space: the drop panel covers it
    var dropArea: CGRect = .zero
    /// The palette row to focus once a keyboard drag ends
    var focusRequest: PaletteItem.Key?

    @ObservationIgnored private var targetFrames: [AnalyticsDropTarget: CGRect] = [:]
    /// Escape ended a pointer drag whose gesture still runs: ignore it until the button is up
    @ObservationIgnored private var gestureCancelled = false
    @ObservationIgnored private var escapeMonitor: Any?

    init(session: any ShellSession) {
        self.session = session
    }

    /// What the view on screen allows
    func context() -> DropContext? {
        guard let sheet = session.activeSheet else { return nil }
        return dropContext(
            sheet, session.activeDataSource, session.chart(for: sheet.id)?.renderInput)
    }

    // MARK: Starting

    /// Return or Space on a palette row
    func pick(_ item: PaletteItem) {
        start(item, mode: .keyboard)
    }

    private func start(_ item: PaletteItem, mode: Mode, at location: CGPoint = .zero) {
        guard let context = context() else { return }
        targetFrames = [:]
        lastMode = mode
        drag = Drag(
            item: item, mode: mode, location: location, context: context,
            offers: targetsFor(item, context))
        if mode == .pointer { watchEscape() }
    }

    // MARK: The pointer

    /// The palette row's gesture moved: the first move starts the drag
    func pointerMoved(_ item: PaletteItem, to location: CGPoint) {
        guard !gestureCancelled else { return }
        if drag == nil { start(item, mode: .pointer, at: location) }
        guard drag?.mode == .pointer else { return }
        drag?.location = location
        let over = target(at: location)
        if drag?.over != over { drag?.over = over }
    }

    /// The button came up: drop on the target under it, or nothing
    func pointerEnded(at location: CGPoint) {
        if gestureCancelled {
            gestureCancelled = false
            return
        }
        guard let drag, drag.mode == .pointer else { return }
        if let target = target(at: location) {
            drop(on: target)
        } else {
            // The gesture is over: end the drag without marking the next one cancelled
            end()
        }
    }

    func setFrame(_ frame: CGRect?, for target: AnalyticsDropTarget) {
        targetFrames[target] = frame
    }

    private func target(at location: CGPoint) -> AnalyticsDropTarget? {
        guard let drag else { return nil }
        return drag.offers.first { offer in
            offer.disabled == nil && targetFrames[offer.target]?.contains(location) == true
        }?.target
    }

    // MARK: Ending

    /// Run the drop's command, one undo step. A constant or custom item opens its dialog after.
    @discardableResult
    func drop(on target: AnalyticsDropTarget) -> Bool {
        guard let drag, let offer = drag.offers.first(where: { $0.target == target }),
            offer.disabled == nil
        else { return false }
        end()
        guard let command = dropCommand(drag.item, target, drag.context),
            session.dispatch(command) == .changed
        else { return false }
        if drag.item.editsAfterDrop, case .axis = target,
            let sheet = session.workbook.sheets.first(where: { $0.id == drag.context.sheet.id }),
            let added = sheet.analytics.last
        {
            editing = .item(added.id)
        }
        return true
    }

    /// Escape: nothing changes, and the rest of this pointer gesture is ignored
    func cancel() {
        guard drag != nil else { return }
        if drag?.mode == .pointer { gestureCancelled = true }
        end()
    }

    private func end() {
        if drag?.mode == .keyboard { focusRequest = drag?.item.key }
        if let escapeMonitor { NSEvent.removeMonitor(escapeMonitor) }
        escapeMonitor = nil
        drag = nil
        targetFrames = [:]
    }

    /// A pointer drag holds no focus, so Escape is watched for the window while it runs
    private func watchEscape() {
        guard escapeMonitor == nil else { return }
        escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard event.keyCode == 53 else { return event }
            let cancelled = MainActor.assumeIsolated { () -> Bool in
                guard let self, self.drag != nil else { return false }
                self.cancel()
                return true
            }
            return cancelled ? nil : event
        }
    }

    // MARK: Pane rows

    func remove(_ item: AnalyticsItem, from sheet: Sheet) {
        session.dispatch(
            removeItemCommand(sheetId: sheet.id, itemId: item.id, label: itemLabel(item)))
    }

    func removeTotals(from sheet: Sheet) {
        session.dispatch(clearTotalsCommand(sheet))
    }
}

extension EnvironmentValues {
    @Entry var analytics: AnalyticsModel?
}
