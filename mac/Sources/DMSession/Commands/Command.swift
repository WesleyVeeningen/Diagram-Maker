import DMSpec
import Foundation

/// One user action on the workbook (port of `Command` in src/ui/store/editorStore.ts). `apply` is
/// always built from the pure DMSpec helpers, so a command that changes nothing hands back an
/// equal workbook and the session adds no undo step.
public struct Command: Sendable {
    /// "Add Region to Rows": the Edit menu reads "Undo Add Region to Rows"
    public var label: String
    /// The same key within 500 ms makes one undo step (slider drags, typing)
    public var mergeKey: String?
    public var apply: @Sendable (Workbook) throws -> Workbook
    /// The sheet to show afterwards, like the new tab after New Worksheet
    public var select: (@Sendable (Workbook) -> Id?)?

    public init(
        _ label: String, mergeKey: String? = nil,
        apply: @escaping @Sendable (Workbook) throws -> Workbook,
        select: (@Sendable (Workbook) -> Id?)? = nil
    ) {
        self.label = label
        self.mergeKey = mergeKey
        self.select = select
        self.apply = apply
    }
}

/// How `dispatch` went
public enum DispatchResult: Hashable, Sendable {
    /// The workbook changed and one undo step was added, or folded into the one before
    case changed
    /// The command ran and changed nothing: no step
    case unchanged
    /// The edit threw: the workbook is as it was
    case failed

    /// Ran without error, whether or not it changed anything
    public var isDone: Bool { self != .failed }
}
