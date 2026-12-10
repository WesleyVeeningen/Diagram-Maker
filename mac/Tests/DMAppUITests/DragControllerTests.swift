import CoreGraphics
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The pill gesture without a mouse: the same calls the views make, with points, a clock and
/// rectangles. What happens between AppKit's events and these calls is one line per callback.
@MainActor @Suite struct DragControllerTests {
    let session = FakeSession(workbook: SampleWorkbook.workbook)
    let controller: DragController
    var clock = Clock()

    final class Clock: @unchecked Sendable {
        var time = 1000.0
    }

    // Laid out like the shell: Columns and Rows across the top, the data pane on the left
    static let regionRow = CGRect(x: 10, y: 300, width: 200, height: 26)
    static let salesRow = CGRect(x: 10, y: 600, width: 200, height: 26)

    init() {
        controller = DragController(session: session)
        let clock = clock
        controller.now = { clock.time }
        controller.register(
            .shelf(.columns), frame: CGRect(x: 400, y: 0, width: 800, height: 34),
            layout: .horizontal, order: 1)
        controller.registerList(
            .shelf(.columns), frame: CGRect(x: 500, y: 5, width: 700, height: 24),
            items: [.pill("p1")])
        controller.register(
            .shelf(.rows), frame: CGRect(x: 400, y: 34, width: 800, height: 34),
            layout: .horizontal, order: 2)
        controller.registerList(
            .shelf(.rows), frame: CGRect(x: 500, y: 39, width: 700, height: 24),
            items: [.pill("p2")])
        controller.register(
            .shelf(.pages), frame: CGRect(x: 240, y: 0, width: 160, height: 80), layout: .vertical,
            order: 3)
        controller.registerList(
            .shelf(.pages), frame: CGRect(x: 250, y: 30, width: 140, height: 30), items: [])
        controller.register(
            .remove, frame: CGRect(x: 0, y: 0, width: 236, height: 800), layout: .single, order: 20)
        controller.setFrame(CGRect(x: 506, y: 6, width: 90, height: 22), for: .pill("p1"))
        controller.setFrame(CGRect(x: 506, y: 40, width: 110, height: 22), for: .pill("p2"))
        controller.setFrame(Self.regionRow, for: .field("region"))
        controller.setFrame(Self.salesRow, for: .field("sales"))
    }

    func text(_ field: Id) -> PillText {
        fieldText(
            findField(session.workbook.dataSources[0], field)!, session.workbook.dataSources[0])
    }

    /// Drag from a point to a point in steps, 1/120 s apart
    func drag(
        _ item: DragItem, from start: CGPoint, to end: CGPoint, source: CGRect, steps: Int = 12
    ) -> DropOutcome? {
        let fieldId: Id = if case .field(let id) = item { id } else { "region" }
        controller.press(item, text: text(fieldId), source: source, at: start)
        for step in 1...steps {
            clock.time += 1.0 / 120
            let t = Double(step) / Double(steps)
            controller.move(
                to: CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t))
        }
        return controller.release(at: end)
    }

    @Test func `the ghost tracks the pointer 1:1 from where it was grabbed`() {
        let grab = CGPoint(x: 30, y: 310)  // 20 in, 10 down
        controller.press(.field("region"), text: text("region"), source: Self.regionRow, at: grab)
        #expect(controller.move(to: CGPoint(x: 31, y: 310)) == false)  // still a click
        #expect(controller.move(to: CGPoint(x: 330, y: 110)))
        #expect(controller.drag?.ghostOrigin == CGPoint(x: 310, y: 100))
        #expect(controller.appearance(of: .field("region")) == .lifted)
    }

    @Test func `a valid target lights up with its slot`() {
        controller.press(
            .field("region"), text: text("region"), source: Self.regionRow,
            at: CGPoint(x: 30, y: 310))
        controller.move(to: CGPoint(x: 900, y: 50))
        #expect(controller.look(of: .shelf(.rows)) == .active)
        #expect(controller.look(of: .shelf(.columns)) == .idle)
        #expect(controller.drag?.slot?.index == 1)
        #expect(controller.insertionLine(in: .shelf(.rows)) != nil)
        // Sales can't go on Pages: no slot, no light
        controller.cancelDrag()
        controller.landAll()
        controller.press(
            .field("sales"), text: text("sales"), source: Self.salesRow, at: CGPoint(x: 30, y: 610))
        controller.move(to: CGPoint(x: 300, y: 50))
        #expect(controller.drag?.slot == nil)
        #expect(controller.look(of: .shelf(.pages)) == .idle)
    }

    @Test
    func `a drop runs session.drop and settles onto the new pill with the pointer's velocity`()
        throws
    {
        let outcome = drag(
            .field("region"), from: CGPoint(x: 30, y: 310), to: CGPoint(x: 900, y: 50),
            source: Self.regionRow)
        #expect(outcome == .accepted(settle: .pill("p5")))
        #expect(session.workbook.sheets[0].rows.map(\.field) == ["sub_category", "region"])
        #expect(session.lastChange == "Add Region to Rows")

        let flight = try #require(controller.flights.first)
        #expect(flight.kind == .settling)
        #expect(flight.lands == .pill("p5"))
        // It leaves from under the pointer, moving the way the pointer moved
        #expect(flight.origin(at: clock.time) == CGPoint(x: 880, y: 40))
        let velocity = flight.spring.velocity(at: 0)
        #expect(velocity.dx > 0 && velocity.dy < 0)
        // The new pill stays hidden under its ghost until it lands
        #expect(controller.appearance(of: .pill("p5")) == .hidden)

        // Layout reports where the pill really is: the flight turns towards it without a jump
        let before = flight.origin(at: clock.time + 0.02)
        clock.time += 0.02
        controller.setFrame(CGRect(x: 622, y: 40, width: 70, height: 22), for: .pill("p5"))
        let turned = try #require(controller.flights.first)
        #expect(turned.spring.target == CGPoint(x: 622, y: 40))
        let after = turned.origin(at: clock.time)
        #expect(abs(after.x - before.x) < 0.001 && abs(after.y - before.y) < 0.001)

        clock.time += turned.duration
        #expect(turned.origin(at: clock.time).x - 622 < 0.5)
    }

    @Test func `a refused drop returns to its source`() throws {
        let outcome = drag(
            .field("sales"), from: CGPoint(x: 30, y: 610), to: CGPoint(x: 300, y: 50),
            source: Self.salesRow)
        #expect(outcome == .refused)
        #expect(session.workbook == SampleWorkbook.workbook)
        let flight = try #require(controller.flights.first)
        #expect(flight.kind == .returning)
        #expect(flight.spring.target == Self.salesRow.origin)
        #expect(controller.appearance(of: .field("sales")) == .lifted)
    }

    @Test func `a ghost can be grabbed mid-flight, from where it is on screen`() throws {
        _ = drag(
            .field("sales"), from: CGPoint(x: 30, y: 610), to: CGPoint(x: 300, y: 50),
            source: Self.salesRow)
        clock.time += 0.05
        let flight = try #require(controller.flights.first)
        let onScreen = flight.origin(at: clock.time)
        let grab = CGPoint(x: onScreen.x + 12, y: onScreen.y + 8)
        controller.grab(flight.id, at: grab)
        #expect(controller.flights.isEmpty)
        #expect(controller.drag?.ghostOrigin == onScreen)
        // and dropped somewhere it fits
        controller.move(to: CGPoint(x: 900, y: 15))
        let outcome = controller.release(at: CGPoint(x: 900, y: 15))
        #expect(outcome == .accepted(settle: .pill("p5")))
        #expect(session.workbook.sheets[0].columns.map(\.field) == ["sales", "sales"])
    }

    @Test func `dragging a pill onto the data pane removes it`() {
        let outcome = drag(
            .pill("p2"), from: CGPoint(x: 520, y: 50), to: CGPoint(x: 100, y: 400),
            source: CGRect(x: 506, y: 40, width: 110, height: 22))
        #expect(outcome == .accepted(settle: nil))
        #expect(session.workbook.sheets[0].rows.isEmpty)
        #expect(controller.flights.first?.kind == .fade)
    }

    @Test func `under Reduce Motion the ghost fades where it was let go`() throws {
        controller.reduceMotion = true
        _ = drag(
            .field("region"), from: CGPoint(x: 30, y: 310), to: CGPoint(x: 900, y: 50),
            source: Self.regionRow)
        let flight = try #require(controller.flights.first)
        #expect(flight.kind == .fade)
        #expect(flight.origin(at: clock.time + 0.1) == flight.origin(at: clock.time))
        #expect(flight.opacity(at: clock.time + Tokens.Duration.fast) < 0.001)
        #expect(flight.duration <= 0.15)
    }

    @Test func `a click is not a drag`() {
        controller.press(
            .field("region"), text: text("region"), source: Self.regionRow,
            at: CGPoint(x: 30, y: 310))
        #expect(controller.release(at: CGPoint(x: 31, y: 311)) == nil)
        #expect(controller.flights.isEmpty)
        #expect(session.workbook == SampleWorkbook.workbook)
    }

    @Test func `the keyboard moves a pill between shelves, with nothing animating`() {
        // Sub-Category is on Rows. Space, Up (to Columns' last slot), Return.
        controller.beginKeyboardMove(.pill("p2"))
        controller.moveKeyboard(.up)
        #expect(controller.keyboard?.slot?.target == .shelf(.columns))
        #expect(controller.keyboard?.slot?.index == 1)
        #expect(controller.look(of: .shelf(.columns)) == .active)
        let outcome = controller.dropKeyboard()
        #expect(outcome == .accepted(settle: .pill("p2")))
        #expect(session.workbook.sheets[0].columns.map(\.id) == ["p1", "p2"])
        #expect(session.workbook.sheets[0].rows.isEmpty)
        #expect(controller.flights.isEmpty)
        #expect(controller.focusRequest == .pill("p2"))
    }

    @Test func `the keyboard steps over targets that refuse the item`() {
        // Sales can't go on Pages, and a field can't be dropped on the data pane, so Down only
        // ever visits Columns and Rows
        controller.beginKeyboardMove(.field("sales"))
        controller.moveKeyboard(.down)
        #expect(controller.keyboard?.slot?.target == .shelf(.columns))
        controller.moveKeyboard(.down)
        #expect(controller.keyboard?.slot?.target == .shelf(.rows))
        controller.moveKeyboard(.down)
        #expect(controller.keyboard?.slot?.target == .shelf(.columns))
        controller.cancelKeyboard()
        #expect(controller.keyboard == nil)
        #expect(session.workbook == SampleWorkbook.workbook)
    }
}

/// The fake session's undo, which the document's dirty dot and Edit menu rely on
@MainActor @Suite struct FakeSessionTests {
    @Test func `a drop is one undo step with the web's label`() {
        let undo = UndoManager()
        undo.groupsByEvent = false
        let session = FakeSession(workbook: SampleWorkbook.workbook, undoManager: undo)
        undo.beginUndoGrouping()
        session.drop(.field("region"), on: .shelf(.rows), slot: 0)
        undo.endUndoGrouping()
        #expect(session.workbook.sheets[0].rows.map(\.field) == ["region", "sub_category"])
        #expect(undo.undoActionName == "Add Region to Rows")
        undo.undo()
        #expect(session.workbook == SampleWorkbook.workbook)
        #expect(undo.redoActionName == "Add Region to Rows")
        undo.redo()
        #expect(session.workbook.sheets[0].rows.count == 2)
    }

    @Test func `a drop where it started adds no step`() {
        let undo = UndoManager()
        let session = FakeSession(workbook: SampleWorkbook.workbook, undoManager: undo)
        #expect(session.drop(.pill("p3"), on: .encoding(.single(.color)), slot: nil).isAccepted)
        #expect(!undo.canUndo)
    }

    @Test func `switching sheets is not an undo step`() {
        let undo = UndoManager()
        let session = FakeSession(workbook: SampleWorkbook.workbook, undoManager: undo)
        session.selectSheet("sheet2")
        #expect(session.activeSheetId == "sheet2")
        #expect(!undo.canUndo)
    }
}
