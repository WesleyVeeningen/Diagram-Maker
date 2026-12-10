import CoreGraphics
import DMCompiler
import DMCore
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// `fixtures/orders.csv`
let ordersCSV = Fixtures.url("fixtures/orders.csv")

/// A session on orders.csv with an undo manager, Region on Rows and SUM(Sales) on Columns, and
/// the filters UI of a window on it
@MainActor
func filterSession() async throws -> (WorkbookSession, FilterEditor, UndoManager) {
    let undo = UndoManager()
    let session = WorkbookSession(undoManager: undo)
    session.debounce = .zero
    session.today = { "2026-11-18" }
    try await session.openDataFile(ordersCSV)
    #expect(session.drop(.field("region"), on: .shelf(.rows), slot: nil).isAccepted)
    #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
    return (session, FilterEditor(session: session), undo)
}

/// Drops a field on Filters the way the gesture does, and tells the editor, as the shell does
@MainActor
@discardableResult
func dropOnFilters(_ field: Id, _ session: WorkbookSession, _ editor: FilterEditor) throws -> Id {
    let outcome = session.drop(.field(field), on: .filters, slot: nil)
    guard case .accepted(.filter(let id)?) = outcome else {
        throw Failure("the drop of \(field) on Filters was refused")
    }
    editor.filterAdded(id)
    return id
}

struct Failure: Error, CustomStringConvertible {
    var description: String
    init(_ description: String) { self.description = description }
}

@MainActor @Suite(.serialized) struct FilterEditorTests {
    // MARK: Dropping opens the dialog

    @Test func `a field dragged onto Filters opens its dialog through the drag controller`()
        async throws
    {
        let (session, editor, _) = try await filterSession()
        defer { Task { await session.close() } }
        let controller = DragController(session: session)
        controller.onFilterAdded = { editor.filterAdded($0) }
        controller.register(
            .filters, frame: CGRect(x: 240, y: 100, width: 196, height: 80), layout: .endOnly,
            order: TargetOrder.filters)
        controller.registerList(
            .filters, frame: CGRect(x: 250, y: 130, width: 176, height: 30), items: [])
        let source = CGRect(x: 10, y: 300, width: 200, height: 26)
        controller.setFrame(source, for: .field("category"))
        let dataSource = session.workbook.dataSources[0]
        let text = fieldText(findField(dataSource, "category")!, dataSource)

        controller.press(.field("category"), text: text, source: source, at: CGPoint(x: 30, y: 310))
        controller.move(to: CGPoint(x: 120, y: 250))
        controller.move(to: CGPoint(x: 300, y: 140))
        let outcome = controller.release(at: CGPoint(x: 300, y: 140))
        #expect(outcome?.isAccepted == true)

        let dialog = try #require(editor.dialog, "the drop opened no dialog")
        #expect(dialog.fresh)
        #expect(dialog.draft.tabs == [.list, .wildcard, .condition, .top])
        #expect(dialog.draft.tab == .list)
        #expect(session.activeSheet?.filters.map(\.field) == ["category"])

        // Moving a filter chip off the card is a removal, not a new filter: no dialog
        editor.cancelDialog()
        #expect(session.activeSheet?.filters.isEmpty == true)
    }

    @Test func `each kind of field gets the dialog for its type`() async throws {
        let (session, editor, _) = try await filterSession()
        defer { Task { await session.close() } }

        try dropOnFilters("customer_name", session, editor)
        #expect(editor.dialog?.draft.tabs == [.list, .wildcard, .condition, .top])
        editor.cancelDialog()

        // Order Date drops as YEAR: a list of years
        try dropOnFilters("order_date", session, editor)
        #expect(editor.dialog?.draft.tabs.contains(.relative) == false)
        editor.cancelDialog()

        // A measure: the aggregation first, then the range
        try dropOnFilters("sales", session, editor)
        var draft = try #require(editor.dialog?.draft)
        #expect(draft.step == .measure)
        draft.chooseMeasure(.allValues)
        draft.next()
        #expect(draft.tab == .range)
        editor.cancelDialog()
        #expect(session.activeSheet?.filters.isEmpty == true)
    }

    @Test func `a continuous date opens on relative dates and range`() async throws {
        let (session, editor, _) = try await filterSession()
        defer { Task { await session.close() } }
        let sheetId = try #require(session.activeSheetId)
        session.apply("Filter Order Date") { workbook in
            try addFilter(
                workbook, sheetId,
                Filter(
                    id: "", field: "order_date", date: .trunc(.day), stage: .dimension,
                    condition: .relativeDate(
                        RelativeDateCondition(unit: .year, mode: .this, includeNull: false))),
                id: "f7")
        }
        editor.openDialog("f7")
        #expect(editor.dialog?.draft.tabs == [.list, .relative, .range, .special])
        #expect(editor.dialog?.draft.tab == .relative)
    }

    // MARK: OK and Cancel

    @Test func `OK after a drop writes the list as one undo step, Cancel leaves nothing`()
        async throws
    {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        let before = session.workbook
        let lastStep = undo.undoActionName

        // Cancel right after the drop: the drop is undone, no step is left behind
        try dropOnFilters("category", session, editor)
        editor.cancelDialog()
        #expect(editor.dialog == nil)
        #expect(session.workbook == before)
        #expect(undo.undoActionName == lastStep)
        #expect(!undo.canRedo || undo.redoActionName.hasPrefix("Filter on"))

        // OK: the drop and the condition, two steps like Tableau's drop then OK
        let id = try dropOnFilters("category", session, editor)
        editor.dialog?.draft.condition = .list(toggleMember(keepAll(), "Technology"))
        #expect(editor.commitDialog())
        #expect(editor.dialog == nil)
        let filter = try #require(session.activeSheet?.filters.first { $0.id == id })
        #expect(filter.condition == .list(ListCondition(values: ["Technology"], exclude: true)))
        #expect(undo.undoActionName == "Filter Category")
        undo.undo()
        #expect(session.activeSheet?.filters.first?.condition == .list(keepAll()))
        undo.undo()
        #expect(session.workbook == before)
    }

    @Test func `the measure step's choice is written with the range in one step`() async throws {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        let id = try dropOnFilters("sales", session, editor)
        editor.dialog?.draft.chooseMeasure(.allValues)
        editor.dialog?.draft.next()
        editor.dialog?.draft.condition = .range(
            RangeCondition(min: .number(100), includeNull: false))
        #expect(editor.commitDialog())
        let rows = try #require(session.activeSheet?.filters.first { $0.id == id })
        #expect(rows.aggregation == nil)
        #expect(rows.stage == .dimension)
        #expect(undo.undoActionName == "Filter Sales")

        editor.openDialog(id)
        #expect(editor.dialog?.draft.step == .condition, "only a drop asks for the aggregation")
        editor.dialog?.draft.chooseMeasure(.aggregate(.sum))
        editor.dialog?.draft.condition = .range(
            RangeCondition(min: .number(1000), includeNull: false))
        #expect(editor.commitDialog())
        let summed = try #require(session.activeSheet?.filters.first { $0.id == id })
        #expect(summed.aggregation == .sum)
        #expect(summed.stage == .measure)
        #expect(undo.undoActionName == "Filter SUM(Sales)")
    }

    @Test func `undo taking the filter away closes its dialog`() async throws {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        try dropOnFilters("region", session, editor)
        undo.undo()
        editor.workbookChanged()
        #expect(editor.dialog == nil)
    }

    // MARK: Cards

    @Test func `Add to Context only changes the stage`() async throws {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        let id = try dropOnFilters("category", session, editor)
        editor.dialog?.draft.condition = .list(keepOnly(["Technology"]))
        editor.commitDialog()
        let before = try #require(session.activeSheet)

        editor.setContext(true, filterId: id)
        let after = try #require(session.activeSheet)
        #expect(undo.undoActionName == "Add Category to Context")
        var expected = before
        expected.filters[0].stage = .context
        #expect(after == expected, "nothing but the stage moved")

        editor.setContext(false, filterId: id)
        #expect(session.activeSheet == before)
        #expect(undo.undoActionName == "Remove Category from Context")
    }

    @Test func `a slider drag is one undo step`() async throws {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        let id = try dropOnFilters("quantity", session, editor)
        editor.dialog?.draft.chooseMeasure(.allValues)
        editor.dialog?.draft.next()
        editor.commitDialog()
        let original = RangeCondition(includeNull: false)
        let steps = undo.canUndo ? 1 : 0
        #expect(steps == 1)

        // The card's slider: the domain from DuckDB, a drag through forty positions, let go once
        editor.loadDomains()
        await editor.settled()
        let domain = editor.loader("card:\(id.string)").domain
        #expect(domain.min == .number(1), "orders.csv's smallest quantity")
        var state = try #require(
            RangeSliderState(condition: original, domain: domain, type: .number))
        state.begin(at: 0)
        var writes = 0
        for step in 0...40 { state.drag(to: Double(step) / 100) }
        if let written = state.end(original) {
            writes += 1
            editor.setCondition(.range(written), filterId: id)
        }
        #expect(writes == 1)
        let filtered = try #require(session.activeSheet?.filters.first { $0.id == id })
        #expect(state.low > 1)
        #expect(
            filtered.condition
                == .range(RangeCondition(min: .number(state.low), includeNull: false)))
        #expect(undo.undoActionName == "Filter Quantity")

        // One undo puts the whole drag back
        undo.undo()
        #expect(session.activeSheet?.filters.first { $0.id == id }?.condition == .range(original))
    }

    @Test func `typing in a card merges into one step`() async throws {
        let (session, editor, undo) = try await filterSession()
        defer { Task { await session.close() } }
        let id = try dropOnFilters("customer_name", session, editor)
        editor.dialog?.draft.tab = .wildcard
        editor.commitDialog()
        let before = session.activeSheet
        for prefix in ["A", "An", "Ann", "Anna"] {
            editor.setCondition(
                .wildcard(
                    WildcardCondition(mode: .contains, pattern: JSString(prefix), exclude: false)),
                filterId: id, live: true)
        }
        undo.undo()
        #expect(session.activeSheet == before)
    }

    // MARK: Domains

    @Test func `members come with all, context or relevant relevance`() async throws {
        let (session, editor, _) = try await filterSession()
        defer { Task { await session.close() } }
        let category = try dropOnFilters("category", session, editor)
        editor.dialog?.draft.condition = .list(keepOnly(["Technology"]))
        editor.commitDialog()
        let sub = try dropOnFilters("sub_category", session, editor)
        editor.commitDialog()

        func members(_ relevance: DomainRelevance) async -> [Scalar] {
            editor.setRelevance(relevance, filterId: sub)
            editor.loadDomains()
            await editor.settled()
            return editor.loader("card:\(sub.string)").domain.members
        }
        let all = await members(.all)
        let relevant = await members(.relevant)
        #expect(all.count > relevant.count)
        #expect(relevant == ["Accessories", "Machines", "Phones"])
        // Category isn't in context yet, so "all values in context" is everything
        #expect(await members(.context) == all)
        editor.setContext(true, filterId: category)
        #expect(await members(.context) == relevant)
    }

    @Test func `a list keeps its members on screen while new ones load`() async throws {
        let (session, editor, _) = try await filterSession()
        defer { Task { await session.close() } }
        let category = try dropOnFilters("category", session, editor)
        editor.dialog?.draft.condition = .list(keepOnly(["Technology"]))
        editor.commitDialog()
        let id = try dropOnFilters("region", session, editor)
        editor.commitDialog()
        editor.loadDomains()
        await editor.settled()
        let loader = editor.loader("card:\(id.string)")
        let regions = loader.domain.members
        #expect(regions == ["East", "North", "South", "West"])

        #expect(editor.relevance(of: category) == .all)

        // A new request: the old members stay while it runs, and typing searches them
        editor.setRelevance(.relevant, filterId: id)
        editor.loadDomains()
        #expect(loader.isLoading)
        #expect(loader.domain.members == regions)
        #expect(matchingMembers(loader.domain.members, "we") == ["West"])
        await editor.settled()
        #expect(!loader.isLoading)
    }
}
