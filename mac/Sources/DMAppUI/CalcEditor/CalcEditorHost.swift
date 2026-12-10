import DMCore
import DMSession
import DMSpec
import Foundation

/// What the calc editor needs from a session: the workbook, and a way to run one edit as one undo
/// step. `WorkbookSession` already has both.
public protocol CalcEditorHost: AnyObject {
    var workbook: Workbook { get }

    /// Runs one edit as one undo step. False when the edit threw.
    @discardableResult
    func apply(_ label: String, select: Id?, _ edit: (Workbook) throws -> Workbook) -> Bool
}

extension WorkbookSession: CalcEditorHost {}

extension CalcEditorHost {
    /// Runs an edit as one undo step and says why it was refused, if it was. The edit is tried on
    /// the current workbook first, so the message is the helper's own.
    @discardableResult
    public func perform(_ label: String, _ edit: (Workbook) throws -> Workbook) -> String? {
        do {
            _ = try edit(workbook)
        } catch let error as SpecError {
            return error.message
        } catch {
            return error.localizedDescription
        }
        return apply(label, select: nil, edit) ? nil : "The change could not be made."
    }

    /// The data pane's Rename for a calc (or any field). Nil when it worked, else why not.
    @discardableResult
    public func renameCalc(_ fieldId: Id, in dataSourceId: Id, to name: String) -> String? {
        let old = findDataSource(workbook, dataSourceId).flatMap { findField($0, fieldId) }
        let label = CalcEdits.renameLabel(old?.name.string ?? name)
        return perform(label) { try CalcEdits.rename($0, dataSourceId, fieldId, name) }
    }

    /// The data pane's Delete for a calc. Nil when it worked, else why not.
    @discardableResult
    public func deleteCalc(_ fieldId: Id, in dataSourceId: Id) -> String? {
        let name = findDataSource(workbook, dataSourceId).flatMap { findField($0, fieldId) }?.name
        let label = CalcEdits.deleteLabel(name?.string ?? fieldId.string)
        return perform(label) { try CalcEdits.delete($0, dataSourceId, fieldId) }
    }
}
