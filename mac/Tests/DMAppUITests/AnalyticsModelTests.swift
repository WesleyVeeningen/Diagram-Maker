import DMCore
import DMSession
import DMSpec
import Foundation
import Observation
import Testing

@testable import DMAppUI

/// A fake session that counts the commands it runs
@Observable
final class CountingSession: ShellSession {
    let inner: FakeSession
    private(set) var dispatched: [String] = []

    init(workbook: Workbook, undoManager: UndoManager? = nil) {
        inner = FakeSession(workbook: workbook, undoManager: undoManager)
    }

    var workbook: Workbook { inner.workbook }
    var activeSheetId: Id? { inner.activeSheetId }
    var lastChange: String? { inner.lastChange }
    var dataStatus: DataStatus { inner.dataStatus }

    func selectSheet(_ id: Id) { inner.selectSheet(id) }

    func drop(_ item: DragItem, on target: DropTarget, slot: Int?) -> DropOutcome {
        inner.drop(item, on: target, slot: slot)
    }

    func setMarkType(_ markType: MarkType, layerId: Id) {
        inner.setMarkType(markType, layerId: layerId)
    }

    func dispatch(_ command: Command) -> DispatchResult {
        dispatched.append(command.label)
        return inner.dispatch(command)
    }

    func setAggregation(_ aggregation: Aggregation, pillId: Id) -> Bool {
        inner.setAggregation(aggregation, pillId: pillId)
    }

    func chart(for sheetId: Id) -> SheetView? { nil }
    func setViewport(_ viewport: Viewport, for sheetId: Id) {}
    func openDataFile(_ url: URL) async throws { try await inner.openDataFile(url) }
    func dataSourceWaiting(for url: URL) -> Id? { nil }
    func attachData(_ url: URL, to dataSourceId: Id) async throws {
        try await inner.attachData(url, to: dataSourceId)
    }
}

/// The drag of an analytics item, from the palette to a target, with no view: the pointer
/// path, the keyboard path, Escape and the dialog that opens after some drops
@MainActor @Suite struct AnalyticsModelTests {
    let undo: UndoManager
    let session: CountingSession
    let model: AnalyticsModel

    init() {
        undo = UndoManager()
        undo.groupsByEvent = false
        // Each test's changes are one open group; a test that undoes closes it first
        undo.beginUndoGrouping()
        session = CountingSession(workbook: analyticsWorkbook(), undoManager: undo)
        model = AnalyticsModel(session: session)
    }

    var sheet: Sheet { session.workbook.sheets[0] }

    /// Where the Pane target of SUM(Sales) is, as the panel would report it
    let paneFrame = CGRect(x: 300, y: 100, width: 100, height: 44)

    @Test func `a pointer drop runs exactly one command that adds the item`() throws {
        model.pointerMoved(.named(.average), to: CGPoint(x: 10, y: 10))
        let drag = try #require(model.drag)
        #expect(drag.mode == .pointer)
        #expect(drag.offers.map(\.label) == ["Table", "Pane", "Cell"])
        model.setFrame(paneFrame, for: .axis(pillId: "p3", scope: .pane))

        model.pointerMoved(.named(.average), to: CGPoint(x: 350, y: 120))
        #expect(model.drag?.over == .axis(pillId: "p3", scope: .pane))
        #expect(model.drag?.location == CGPoint(x: 350, y: 120))

        model.pointerEnded(at: CGPoint(x: 350, y: 120))

        #expect(model.drag == nil)
        #expect(session.dispatched == ["Add Average Line"])
        guard case .referenceLine(let line)? = sheet.analytics.first else {
            Issue.record("expected an average line")
            return
        }
        #expect(sheet.analytics.count == 1)
        #expect(
            line.placement == AxisPlacement(id: line.placement.id, scope: .pane, axisPillId: "p3"))
        // An average opens no dialog
        #expect(model.editing == nil)
        undo.endUndoGrouping()
        #expect(undo.undoActionName == "Add Average Line")
        undo.undo()
        #expect(sheet.analytics.isEmpty)
    }

    @Test func `a release away from the targets changes nothing`() {
        model.pointerMoved(.named(.average), to: CGPoint(x: 10, y: 10))
        model.setFrame(paneFrame, for: .axis(pillId: "p3", scope: .pane))
        model.pointerEnded(at: CGPoint(x: 20, y: 20))
        #expect(model.drag == nil)
        #expect(session.dispatched.isEmpty)
        // The next drag starts and drops as usual
        model.pointerMoved(.named(.average), to: CGPoint(x: 10, y: 10))
        #expect(model.drag != nil)
        model.setFrame(paneFrame, for: .axis(pillId: "p3", scope: .pane))
        model.pointerMoved(.named(.average), to: CGPoint(x: 350, y: 120))
        model.pointerEnded(at: CGPoint(x: 350, y: 120))
        #expect(session.dispatched.count == 1)
    }

    @Test func `a disabled target is never under the pointer`() {
        model.pointerMoved(.named(.trend), to: CGPoint(x: 10, y: 10))
        model.setFrame(paneFrame, for: .model(.linear))
        model.pointerMoved(.named(.trend), to: CGPoint(x: 350, y: 120))
        #expect(model.drag?.over == nil)
        model.pointerEnded(at: CGPoint(x: 350, y: 120))
        #expect(session.dispatched.isEmpty)
        #expect(!model.drop(on: .model(.linear)))
    }

    @Test func `Escape ends a pointer drag until the button comes up`() {
        model.pointerMoved(.named(.average), to: CGPoint(x: 10, y: 10))
        model.setFrame(paneFrame, for: .axis(pillId: "p3", scope: .pane))
        model.cancel()
        #expect(model.drag == nil)
        // The gesture still runs: it doesn't start a new drag, and its release drops nothing
        model.pointerMoved(.named(.average), to: CGPoint(x: 350, y: 120))
        #expect(model.drag == nil)
        model.pointerEnded(at: CGPoint(x: 350, y: 120))
        #expect(session.dispatched.isEmpty)
        // The next press drags again
        model.pointerMoved(.named(.average), to: CGPoint(x: 10, y: 10))
        #expect(model.drag != nil)
    }

    @Test func `picked from the keyboard, a target takes it and focus goes back`() {
        model.pick(.named(.constant))
        #expect(model.drag?.mode == .keyboard)
        #expect(model.lastMode == .keyboard)
        #expect(model.drop(on: .axis(pillId: "p3", scope: .table)))
        #expect(model.drag == nil)
        #expect(model.focusRequest == .constant)
        #expect(session.dispatched == ["Add Constant Line"])
        // A constant line's value is the user's to pick: its dialog opens on the new line
        let added = sheet.analytics.last
        #expect(added.map { model.editing == .item($0.id) } == true)
    }

    @Test func `Escape on a keyboard pick changes nothing`() {
        model.pick(.named(.average))
        model.cancel()
        #expect(model.drag == nil)
        #expect(session.dispatched.isEmpty)
        #expect(model.focusRequest == .average)
    }

    @Test func `totals drop on subtotals, and Remove on the Totals row clears them in one step`() {
        model.pick(.named(.totals))
        #expect(model.drag?.offers.map(\.disabled) == [nil, nil, "Needs headers on Columns"])
        #expect(model.drop(on: .totals(.subtotals)))
        #expect(sheet.rows.first?.subtotals == true)
        #expect(model.editing == nil)

        model.removeTotals(from: sheet)
        #expect(sheet.rows.allSatisfy { $0.subtotals == nil })
        #expect(session.dispatched == ["Add all subtotals", "Remove totals"])
    }

    @Test func `Remove on an item row is one command`() {
        model.pick(.named(.average))
        model.drop(on: .axis(pillId: "p3", scope: .cell))
        let line = sheet.analytics[0]
        model.remove(line, from: sheet)
        #expect(sheet.analytics.isEmpty)
        #expect(session.dispatched == ["Add Average Line", "Remove Average Line"])
    }
}
