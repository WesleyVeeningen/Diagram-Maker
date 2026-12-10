import DMSpec
import Foundation

/// What undo puts back: the workbook and the sheet it happened on (port of `Snapshot` in
/// src/ui/store/history.ts). Selection and hover are never part of it, and history is never
/// saved in the file.
public struct Snapshot: Equatable, Sendable {
    public var workbook: Workbook
    public var activeSheetId: Id?
}

/// Registers workbook snapshots on the document's `UndoManager` (docs/mac/architecture.md §8.2).
/// The web keeps its own stack of snapshots; here the manager is the stack, so the Edit menu, the
/// dirty dot and autosave come with it.
///
/// - Every step registers the inverse (a restore of the state before) and sets the action name.
/// - The same merge key again within 500 ms folds into the step before: nothing new is
///   registered, so that step keeps the first "before".
/// - Grouping is explicit. `groupsByEvent` is off and each step opens and closes its own group,
///   so undo behaves the same with and without a run loop, which the headless tests rely on.
final class UndoRecorder {
    /// Steps with the same merge key within this window become one undo step
    static let mergeWindow: Duration = .milliseconds(500)

    weak var undoManager: UndoManager? {
        didSet { undoManager?.groupsByEvent = false }
    }
    /// The clock the merge window reads, so tests don't wait
    var now: () -> ContinuousClock.Instant = { ContinuousClock.now }
    /// Puts a snapshot in place and registers the way back. Set by the session.
    var restore: ((Snapshot, String) -> Void)?

    /// The step that is on top of the undo stack and may still fold in a repeat
    private var open: (mergeKey: String, at: ContinuousClock.Instant)?

    /// Forget the open step: undo, redo or a document load came in between
    func closeStep() { open = nil }

    /// Folds this change into the step on top when it repeats that step's merge key within the
    /// window. True means it did, and nothing more is to be registered.
    /// The step keeps the name it was registered with: a closed group can't be renamed, and a
    /// repeated merge key is the same kind of change.
    func merge(_ mergeKey: String?) -> Bool {
        guard let manager = undoManager, let mergeKey, let open, open.mergeKey == mergeKey,
            manager.canUndo, !manager.isUndoing, !manager.isRedoing
        else { return false }
        let at = now()
        guard at - open.at <= Self.mergeWindow else { return false }
        self.open = (mergeKey, at)
        return true
    }

    /// Registers the way back to `before`
    func register(before: Snapshot, label: String, mergeKey: String?) {
        guard let manager = undoManager else { return }
        let stepping = !manager.isUndoing && !manager.isRedoing
        // Our own group, unless the caller already holds one open
        let ownGroup = manager.groupingLevel == 0
        if ownGroup { manager.beginUndoGrouping() }
        manager.registerUndo(withTarget: self) { recorder in
            MainActor.assumeIsolated {
                recorder.closeStep()
                recorder.restore?(before, label)
            }
        }
        manager.setActionName(label)
        if ownGroup { manager.endUndoGrouping() }
        // Only a fresh step can take repeats. A restore registers the opposite step.
        open = stepping ? mergeKey.map { ($0, now()) } : nil
    }
}
