import DMCore
import DMSpec
import Foundation
import Observation

/// What the shell needs from a session, and nothing more. The real `WorkbookSession` (DMSession,
/// #89) conforms to it; until then `FakeSession` stands behind it, so the shell, its drag
/// gesture and its tests don't wait for the engine.
public protocol ShellSession: AnyObject, Observable {
    var workbook: Workbook { get }
    /// The sheet on screen. Switching tabs is not an undo step.
    var activeSheetId: Id? { get }
    /// The last change, for the status bar: "Add Region to Rows"
    var lastChange: String? { get }

    func selectSheet(_ id: Id)

    /// Run a drop: the one call the pill gesture and the keyboard make once a target is chosen,
    /// so a test performs the same drop without a mouse
    @discardableResult func drop(_ item: DragItem, on target: DropTarget, slot: Int?) -> DropOutcome

    func setMarkType(_ markType: MarkType, layerId: Id)
}

/// How a drop went
public enum DropOutcome: Hashable, Sendable {
    /// `canDrop` said no, or the edit failed: the pill goes back where it came from
    case refused
    /// It landed. `settle` is the pill or filter it became, to settle the ghost onto.
    case accepted(settle: Settle?)

    public var isAccepted: Bool { self != .refused }
}

extension ShellSession {
    public var activeSheet: Sheet? {
        activeSheetId.flatMap { findSheet(workbook, $0) }
    }

    public var activeDataSource: DataSource? {
        activeSheet.flatMap { sheetSource(workbook, $0) } ?? workbook.dataSources.first
    }

    public func verdict(_ item: DragItem, on target: DropTarget) -> Verdict {
        guard let sheet = activeSheet else { return .no }
        return canDrop(item, target, sheet, workbook)
    }
}

/// A session with no engine: it holds the workbook, runs drops through the ported rules and
/// registers undo steps, which is all the shell can see of a session.
@Observable
public final class FakeSession: ShellSession {
    public private(set) var workbook: Workbook
    public private(set) var activeSheetId: Id?
    public private(set) var lastChange: String?

    /// The document's undo manager, so the dirty dot and Undo in the Edit menu work
    @ObservationIgnored public weak var undoManager: UndoManager?

    public init(workbook: Workbook, undoManager: UndoManager? = nil) {
        self.workbook = workbook
        self.activeSheetId = workbook.order.first { findSheet(workbook, $0) != nil }
        self.undoManager = undoManager
    }

    public func selectSheet(_ id: Id) {
        guard findSheet(workbook, id) != nil else { return }
        activeSheetId = id
    }

    @discardableResult
    public func drop(_ item: DragItem, on target: DropTarget, slot: Int?) -> DropOutcome {
        guard let sheet = activeSheet,
            let command = dropCommand(item, target, slot: slot, sheet, workbook),
            let after = try? command.apply(workbook)
        else { return .refused }
        // A drop where it started adds no undo step
        if after != workbook { commit(after, label: command.label) }
        return .accepted(settle: command.settle)
    }

    public func setMarkType(_ markType: MarkType, layerId: Id) {
        guard let sheetId = activeSheetId,
            let sheetIndex = workbook.sheets.firstIndex(where: { $0.id == sheetId }),
            let layerIndex = workbook.sheets[sheetIndex].layers.firstIndex(where: {
                $0.id == layerId
            }),
            workbook.sheets[sheetIndex].layers[layerIndex].markType != markType
        else { return }
        var after = workbook
        after.sheets[sheetIndex].layers[layerIndex].markType = markType
        commit(after, label: "Change Mark Type")
    }

    private func commit(_ after: Workbook, label: String) {
        let before = workbook
        let activeBefore = activeSheetId
        workbook = after
        lastChange = label
        undoManager?.registerUndo(withTarget: self) { session in
            MainActor.assumeIsolated {
                session.restore(before, active: activeBefore, label: label)
            }
        }
        undoManager?.setActionName(label)
    }

    /// Undo and redo: swap the workbook back and register the opposite step
    private func restore(_ workbook: Workbook, active: Id?, label: String) {
        let before = self.workbook
        let activeBefore = activeSheetId
        self.workbook = workbook
        activeSheetId = active
        lastChange = label
        undoManager?.registerUndo(withTarget: self) { session in
            MainActor.assumeIsolated {
                session.restore(before, active: activeBefore, label: label)
            }
        }
        undoManager?.setActionName(label)
    }
}
