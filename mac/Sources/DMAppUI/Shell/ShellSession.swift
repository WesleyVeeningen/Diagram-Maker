import DMCore
import DMSession
import DMSpec
import Foundation
import Observation

/// What the shell needs from a session, and nothing more. The real `WorkbookSession` (DMSession)
/// conforms to it below; `FakeSession` stands in where there is no engine (view snapshots of the
/// sample workbook and the drag gesture's tests).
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

    /// Run one command as one undo step: the Marks card, the pill menu and Show Me. A command
    /// that changes nothing adds no step.
    @discardableResult func dispatch(_ command: Command) -> DispatchResult

    /// The pill menu's aggregation: SUM, AVG, COUNT
    @discardableResult func setAggregation(_ aggregation: Aggregation, pillId: Id) -> Bool

    /// Reading a data file into the engine
    var dataStatus: DataStatus { get }

    /// The chart of a sheet. `nil` where there is no engine to draw it.
    func chart(for sheetId: Id) -> SheetView?

    /// The chart's size or appearance changed: the scene is rebuilt, nothing else
    func setViewport(_ viewport: Viewport, for sheetId: Id)

    /// Reads a data file and opens a workbook on it (File › Open, a drop on the window)
    func openDataFile(_ url: URL) async throws

    /// The data source that waits for a file of this name, in a workbook read from disk
    func dataSourceWaiting(for url: URL) -> Id?

    /// Reads the file behind a data source that waits for it, keeping the workbook
    func attachData(_ url: URL, to dataSourceId: Id) async throws
}

extension WorkbookSession: ShellSession {
    @discardableResult
    public func drop(_ item: DragItem, on target: DropTarget, slot: Int?) -> DropOutcome {
        guard let sheet = activeSheet,
            let command = dropCommand(item, target, slot: slot, sheet, workbook),
            apply(command.label, command.apply)
        else { return .refused }
        return .accepted(settle: command.settle)
    }

    public func chart(for sheetId: Id) -> SheetView? {
        view(for: sheetId)
    }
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

    public func setAggregation(_ aggregation: Aggregation, pillId: Id) -> Bool {
        guard let sheetId = activeSheetId,
            let after = try? DMSpec.setAggregation(workbook, sheetId, pillId, aggregation)
        else { return false }
        if after != workbook {
            commit(after, label: "Change Aggregation to \(aggregation.rawValue.uppercased())")
        }
        return true
    }

    @discardableResult
    public func dispatch(_ command: Command) -> DispatchResult {
        guard let after = try? command.apply(workbook) else { return .failed }
        guard after != workbook else { return .unchanged }
        commit(after, label: command.label)
        return .changed
    }

    public var dataStatus: DataStatus { .idle }

    public func chart(for sheetId: Id) -> SheetView? { nil }

    public func setViewport(_ viewport: Viewport, for sheetId: Id) {}

    public func openDataFile(_ url: URL) async throws {
        throw WorkbookDocumentError.unreadable("The sample session has no data engine")
    }

    public func dataSourceWaiting(for url: URL) -> Id? { nil }

    public func attachData(_ url: URL, to dataSourceId: Id) async throws {
        throw WorkbookDocumentError.unreadable("The sample session has no data engine")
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
