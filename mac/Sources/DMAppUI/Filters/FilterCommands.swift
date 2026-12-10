import DMCompiler
import DMSession
import DMSpec
import Foundation

// Filter commands for the dialog and the quick filter cards (port of src/ui/filters/commands.ts).
// Each wraps a DMSpec helper, so every change is one undo step. Typing merges into one step per
// filter; a slider writes once, when it is let go.

/// What the filters UI needs from a session beyond the shell's: commands with merge keys, and the
/// values a control offers. `WorkbookSession` is the one real session.
public protocol FilterSession: ShellSession {
    @discardableResult func dispatch(_ command: Command) -> DispatchResult

    func filterDomain(
        for filter: Filter, sheetId: Id, need: DomainNeed, relevance: DomainRelevance
    ) async -> FilterDomain

    /// The same answer when it needs no query, so a control can draw it right away
    func cachedFilterDomain(
        for filter: Filter, sheetId: Id, need: DomainNeed, relevance: DomainRelevance
    ) -> FilterDomain?

    var undoManager: UndoManager? { get }
}

extension WorkbookSession: FilterSession {}

/// `live` changes come from a control that fires while the user is still typing: they merge into
/// one undo step per filter
public func conditionCommand(
    sheetId: Id, filterId: Id, title: String, condition: FilterCondition, live: Bool = false
) -> Command {
    Command(
        "Filter \(title)", mergeKey: live ? "filter:\(sheetId.string):\(filterId.string)" : nil
    ) { workbook in
        try setFilterCondition(workbook, sheetId, filterId, condition)
    }
}

/// "Add to Context" only changes the stage, nothing else about the filter
public func stageCommand(sheetId: Id, filterId: Id, title: String, stage: FilterStage) -> Command {
    let label = stage == .context ? "Add \(title) to Context" : "Remove \(title) from Context"
    return Command(label) { workbook in try setFilterStage(workbook, sheetId, filterId, stage) }
}

public func removeFilterCommand(sheetId: Id, filterId: Id, title: String) -> Command {
    Command("Remove Filter on \(title)") { workbook in
        try removeFilter(workbook, sheetId, filterId)
    }
}

/// The dialog's OK: the condition, the stage and, for a measure, the aggregation ("All values" is
/// none) in one undo step
public func editFilterCommand(sheetId: Id, edited: Filter, title: String) -> Command {
    Command("Filter \(title)") { workbook in
        guard let sheet = findSheet(workbook, sheetId),
            let current = sheet.filters.first(where: { $0.id == edited.id })
        else { throw SpecError("Unknown filter \"\(edited.id.string)\"") }
        var after = try setFilterCondition(workbook, sheetId, edited.id, edited.condition)
        if current.aggregation != edited.aggregation {
            // The aggregation goes first: the measure stage needs one
            after = try setFilterAggregation(after, sheetId, edited.id, edited.aggregation)
        }
        return try setFilterStage(after, sheetId, edited.id, edited.stage)
    }
}

/// DMSpec has no helper for a filter's aggregation (only a drop sets it), so the dialog's measure
/// step writes it here. Taking it away ("All values") makes the filter row level.
nonisolated private func setFilterAggregation(
    _ workbook: Workbook, _ sheetId: Id, _ filterId: Id, _ aggregation: Aggregation?
) throws -> Workbook {
    guard let sheetIndex = workbook.sheets.firstIndex(where: { $0.id == sheetId }),
        let index = workbook.sheets[sheetIndex].filters.firstIndex(where: { $0.id == filterId })
    else { throw SpecError("Unknown filter \"\(filterId.string)\"") }
    var after = workbook
    after.sheets[sheetIndex].filters[index].aggregation = aggregation
    if aggregation == nil && after.sheets[sheetIndex].filters[index].stage == .measure {
        after.sheets[sheetIndex].filters[index].stage = .dimension
    }
    return after
}
