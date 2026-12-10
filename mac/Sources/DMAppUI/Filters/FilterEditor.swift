import DMCompiler
import DMCore
import DMSession
import DMSpec
import Foundation
import Observation
import SwiftUI

/// The values one control shows, loaded off the main actor's way. A new request keeps the last
/// answer on screen until its own arrives, so a list never empties under the pointer and the
/// search field never waits for DuckDB: filtering the members as you type is local.
@Observable
public final class DomainLoader {
    public struct Request: Hashable, Sendable {
        public var filter: Filter
        public var sheet: Sheet
        public var dataSource: DataSource
        public var need: DomainNeed
        public var relevance: DomainRelevance
    }

    public private(set) var domain: FilterDomain = .none
    public private(set) var isLoading = false
    @ObservationIgnored private var request: Request?
    @ObservationIgnored private var task: Task<Void, Never>?

    public init() {}

    public func load(_ request: Request?, session: (any FilterSession)?) {
        guard request != self.request else { return }
        self.request = request
        task?.cancel()
        task = nil
        guard let request, let session else {
            domain = .none
            isLoading = false
            return
        }
        if let known = session.cachedFilterDomain(
            for: request.filter, sheetId: request.sheet.id, need: request.need,
            relevance: request.relevance)
        {
            domain = known
            isLoading = false
            return
        }
        isLoading = true
        task = Task { [weak self] in
            let answer = await session.filterDomain(
                for: request.filter, sheetId: request.sheet.id, need: request.need,
                relevance: request.relevance)
            // The answer for an older request is no answer for this one
            guard let self, self.request == request else { return }
            self.domain = answer
            self.isLoading = false
        }
    }

    /// Waits for the answer on its way, if any
    public func settled() async {
        while let task {
            await task.value
            if self.task == task { self.task = nil }
        }
    }
}

/// The filters UI of one window (port of FilterDialogProvider and the quick filters' state in
/// src/ui/filters): which dialog is open and its draft, each card's relevance, and the commands
/// the cards and the dialog run. Views only draw this and call it, so a test drives the same
/// calls without a window.
@Observable
public final class FilterEditor {
    @ObservationIgnored public let session: (any FilterSession)?

    /// The dialog on screen, if any
    public var dialog: Dialog?

    public struct Dialog: Identifiable, Hashable {
        public var sheetId: Id
        public var draft: FilterDraft
        /// Opened by a drop: Cancel takes the filter away again, like Tableau
        public var fresh: Bool
        public var id: Id { draft.original.id }
    }

    /// Each card's "All values in database" / "Only relevant values" / "All values in context".
    /// Window state, not spec: the workbook format has no place for it.
    public private(set) var relevance: [Id: DomainRelevance] = [:]

    @ObservationIgnored private var loaders: [String: DomainLoader] = [:]
    /// The workbook and undo name right after the drop that opened a fresh dialog
    @ObservationIgnored private var freshDrop: (workbook: Workbook, undoName: String)?

    public init(session: any ShellSession) {
        self.session = session as? any FilterSession
    }

    private var workbook: Workbook? { session?.workbook }

    private func context(_ filterId: Id, sheetId: Id? = nil)
        -> (sheet: Sheet, dataSource: DataSource, filter: Filter)?
    {
        guard let session, let id = sheetId ?? session.activeSheetId,
            let sheet = findSheet(session.workbook, id),
            let dataSource = sheetSource(session.workbook, sheet),
            let filter = sheet.filters.first(where: { $0.id == filterId })
        else { return nil }
        return (sheet, dataSource, filter)
    }

    // MARK: The dialog

    /// Opens the dialog for a filter of the sheet on screen
    public func openDialog(_ filterId: Id, fresh: Bool = false) {
        guard let (sheet, dataSource, filter) = context(filterId) else { return }
        dialog = Dialog(
            sheetId: sheet.id, draft: FilterDraft(filter, dataSource: dataSource, fresh: fresh),
            fresh: fresh)
        freshDrop =
            fresh
            ? (session?.workbook ?? createWorkbook(), session?.undoManager?.undoActionName ?? "")
            : nil
    }

    /// A drop on Filters made this filter: its dialog opens, for its type
    public func filterAdded(_ filterId: Id) {
        openDialog(filterId, fresh: true)
    }

    /// OK: the draft of the tab on screen, the stage and the aggregation, as one undo step
    @discardableResult
    public func commitDialog() -> Bool {
        guard let dialog, let session, let edited = dialog.draft.result,
            let (_, dataSource, _) = context(dialog.id, sheetId: dialog.sheetId)
        else { return false }
        let title = filterTitle(edited, dataSource)
        guard
            session.dispatch(
                editFilterCommand(sheetId: dialog.sheetId, edited: edited, title: title)
            ).isDone
        else { return false }
        close()
        return true
    }

    /// Cancel and Escape write nothing. After a drop, the filter the drop added goes too: by
    /// undoing the drop when nothing came after it, so no extra step is left behind.
    public func cancelDialog() {
        guard let dialog else { return }
        if dialog.fresh, let session, context(dialog.id, sheetId: dialog.sheetId) != nil {
            if let manager = session.undoManager, let freshDrop, manager.canUndo,
                session.workbook == freshDrop.workbook, manager.undoActionName == freshDrop.undoName
            {
                manager.undo()
            } else if let (_, dataSource, filter) = context(dialog.id, sheetId: dialog.sheetId) {
                session.dispatch(
                    removeFilterCommand(
                        sheetId: dialog.sheetId, filterId: filter.id,
                        title: filterTitle(filter, dataSource)))
            }
        }
        close()
    }

    private func close() {
        dialog = nil
        freshDrop = nil
    }

    /// Undo can take the filter away while its dialog is open: the dialog goes with it
    public func workbookChanged() {
        guard let dialog, context(dialog.id, sheetId: dialog.sheetId) == nil else { return }
        close()
    }

    // MARK: Cards

    /// A card's control changed the condition. `live`: still typing, so it merges into one step.
    public func setCondition(_ condition: FilterCondition, filterId: Id, live: Bool = false) {
        guard let session, let (sheet, dataSource, filter) = context(filterId) else { return }
        session.dispatch(
            conditionCommand(
                sheetId: sheet.id, filterId: filterId, title: filterTitle(filter, dataSource),
                condition: condition, live: live))
    }

    /// "Add to Context" and back: only the stage changes
    public func setContext(_ inContext: Bool, filterId: Id) {
        guard let session, let (sheet, dataSource, filter) = context(filterId),
            filter.stage == .dimension || filter.stage == .context
        else { return }
        session.dispatch(
            stageCommand(
                sheetId: sheet.id, filterId: filterId, title: filterTitle(filter, dataSource),
                stage: inContext ? .context : .dimension))
    }

    public func remove(_ filterId: Id) {
        guard let session, let (sheet, dataSource, filter) = context(filterId) else { return }
        session.dispatch(
            removeFilterCommand(
                sheetId: sheet.id, filterId: filterId, title: filterTitle(filter, dataSource)))
    }

    public func relevance(of filterId: Id) -> DomainRelevance {
        relevance[filterId] ?? .all
    }

    public func setRelevance(_ relevance: DomainRelevance, filterId: Id) {
        self.relevance[filterId] = relevance
    }

    // MARK: Domains

    /// The loader behind one control: "card:f1", "dialog"
    public func loader(_ key: String) -> DomainLoader {
        if let loader = loaders[key] { return loader }
        let made = DomainLoader()
        loaders[key] = made
        return made
    }

    /// What a card's control needs loaded, on the sheet on screen
    public func cardRequest(_ filterId: Id) -> DomainLoader.Request? {
        guard let (sheet, dataSource, filter) = context(filterId),
            let need = needOf(filter.condition)
        else { return nil }
        return DomainLoader.Request(
            filter: filter, sheet: sheet, dataSource: dataSource, need: need,
            relevance: relevance(of: filterId))
    }

    /// What the dialog's tab on screen needs loaded. Always "all values": the dialog is where
    /// a member that is filtered out elsewhere can be picked again.
    public var dialogRequest: DomainLoader.Request? {
        guard let dialog, let sheet = workbook.flatMap({ findSheet($0, dialog.sheetId) }),
            let need = dialog.draft.need
        else { return nil }
        var filter = dialog.draft.shape
        filter.condition = dialog.draft.condition
        return DomainLoader.Request(
            filter: filter, sheet: sheet, dataSource: dialog.draft.dataSource, need: need,
            relevance: .all)
    }

    /// Starts every domain the sheet on screen shows (the cards, and the dialog if it is open)
    public func loadDomains() {
        for filter in session?.activeSheet?.filters ?? [] {
            loader("card:\(filter.id.string)").load(cardRequest(filter.id), session: session)
        }
        loader("dialog").load(dialogRequest, session: session)
    }

    /// Waits until every domain query on its way has answered
    public func settled() async {
        for loader in loaders.values { await loader.settled() }
    }
}

extension EnvironmentValues {
    @Entry public var filterEditor: FilterEditor?
}
