import CoreGraphics
import Testing

@testable import DMAppUI

/// Slots, the target under the pointer and keyboard stepping, with plain rectangles
@Suite struct DropGeometryTests {
    // Columns at y 0–34 with two pills, Rows at y 34–68 empty, a Color tile inside a Marks card
    static let columns = TargetGeometry(
        target: .shelf(.columns), frame: CGRect(x: 0, y: 0, width: 600, height: 34),
        listFrame: CGRect(x: 100, y: 5, width: 500, height: 24), layout: .horizontal,
        items: [
            CGRect(x: 106, y: 6, width: 80, height: 22),
            CGRect(x: 192, y: 6, width: 60, height: 22),
        ],
        order: 1)
    static let rows = TargetGeometry(
        target: .shelf(.rows), frame: CGRect(x: 0, y: 34, width: 600, height: 34),
        listFrame: CGRect(x: 100, y: 39, width: 500, height: 24), layout: .horizontal, order: 2)
    static let filters = TargetGeometry(
        target: .filters, frame: CGRect(x: 0, y: 100, width: 200, height: 120),
        listFrame: CGRect(x: 10, y: 130, width: 180, height: 60), layout: .endOnly,
        items: [
            CGRect(x: 10, y: 130, width: 120, height: 22),
            CGRect(x: 10, y: 158, width: 90, height: 22),
        ],
        order: 4)
    static let marks = TargetGeometry(
        target: .encoding(.list(.detail)), frame: CGRect(x: 0, y: 300, width: 200, height: 200),
        layout: .single, order: 5)
    static let color = TargetGeometry(
        target: .encoding(.single(.color)), frame: CGRect(x: 10, y: 310, width: 60, height: 44),
        layout: .single, order: 6)
    static let all = [columns, rows, filters, marks, color]

    @Test func `a shelf has a slot before each pill and one after the last`() {
        let found = slots(of: Self.columns)
        #expect(found.map(\.index) == [0, 1, 2])
        #expect(found[0].point.x == 103)
        #expect(found[1].point.x == 189)
        #expect(found[2].point.x == 255)
        #expect(
            found[2].line == InsertionLine(from: CGPoint(x: 255, y: 6), to: CGPoint(x: 255, y: 28)))
    }

    @Test func `an empty shelf has one slot at its start`() {
        let found = slots(of: Self.rows)
        #expect(found.count == 1)
        #expect(found[0].index == 0)
        #expect(found[0].line?.from.x == 110)
    }

    @Test func `Filters only adds at the end`() {
        let found = slots(of: Self.filters)
        #expect(found.count == 1)
        #expect(found[0].index == nil)
        #expect(found[0].point.y == 183)
    }

    @Test func `the pointer picks the nearest slot of the target under it`() {
        #expect(dropTarget(at: CGPoint(x: 150, y: 17), in: Self.all)?.index == 1)
        #expect(dropTarget(at: CGPoint(x: 500, y: 17), in: Self.all)?.index == 2)
        #expect(dropTarget(at: CGPoint(x: 120, y: 50), in: Self.all)?.target == .shelf(.rows))
        #expect(dropTarget(at: CGPoint(x: 700, y: 700), in: Self.all) == nil)
    }

    @Test func `nested targets: the smallest one wins`() {
        #expect(
            dropTarget(at: CGPoint(x: 30, y: 330), in: Self.all)?.target
                == .encoding(.single(.color)))
        #expect(
            dropTarget(at: CGPoint(x: 150, y: 450), in: Self.all)?.target
                == .encoding(.list(.detail)))
    }

    @Test func `keyboard: left and right step through slots, crossing targets`() {
        let targets = [Self.columns, Self.rows]
        let first = nextKeyboardSlot(targets, from: (.shelf(.columns), 2), .right)
        #expect(first?.target == .shelf(.rows))
        #expect(first?.index == 0)
        let back = nextKeyboardSlot(targets, from: (.shelf(.rows), 0), .left)
        #expect(back?.target == .shelf(.columns))
        #expect(back?.index == 2)
        let inside = nextKeyboardSlot(targets, from: (.shelf(.columns), 1), .left)
        #expect(inside?.index == 0)
    }

    @Test func `keyboard: up and down jump between targets to their last slot`() {
        // The order comes from `order`, not from the array
        let targets = [Self.rows, Self.columns, Self.filters]
        #expect(nextKeyboardSlot(targets, from: nil, .down)?.target == .shelf(.columns))
        #expect(nextKeyboardSlot(targets, from: nil, .down)?.index == 2)
        #expect(
            nextKeyboardSlot(targets, from: (.shelf(.columns), 0), .down)?.target == .shelf(.rows))
        #expect(nextKeyboardSlot(targets, from: (.filters, nil), .down)?.target == .shelf(.columns))
        #expect(nextKeyboardSlot(targets, from: (.shelf(.columns), 1), .up)?.target == .filters)
    }
}

/// The settle motion
@Suite struct SpringTests {
    @Test func `starts where it is, at the pointer's velocity`() {
        let spring = CriticalSpring(from: 100, to: 0, velocity: 800, response: 0.3)
        #expect(spring.position(at: 0) == 100)
        #expect(spring.velocity(at: 0) == 800)
    }

    @Test(arguments: [-2000.0, -300, 0, 300, 2000])
    func `critically damped: it never overshoots the target`(velocity: Double) {
        let spring = CriticalSpring(from: 200, to: 0, velocity: velocity, response: 0.3)
        var crossed = 0
        var previous = spring.position(at: 0)
        for frame in 1...240 {
            let position = spring.position(at: Double(frame) / 120)
            if (previous > 0.01 && position < -0.01) || (previous < -0.01 && position > 0.01) {
                crossed += 1
            }
            previous = position
        }
        // A critically damped spring crosses zero at most once (when thrown past it), and only
        // when the throw is towards the target faster than the spring would go by itself
        #expect(crossed <= 1)
        #expect(spring.isSettled(at: spring.settleTime))
    }

    @Test func `settles in about its response, within the motion budget`() {
        let spring = CriticalSpring(from: 240, to: 0, velocity: 0, response: Tokens.settleResponse)
        #expect(spring.settleTime > 0.2)
        #expect(spring.settleTime < 0.55)
    }

    @Test func `retargeting keeps position and velocity`() {
        let spring = Spring2D(
            from: CGPoint(x: 0, y: 0), to: CGPoint(x: 100, y: 50),
            velocity: CGVector(dx: 300, dy: -200), response: 0.3)
        let moved = spring.retargeted(to: CGPoint(x: 140, y: 60), at: 0.05)
        #expect(moved.position(at: 0) == spring.position(at: 0.05))
        let before = spring.velocity(at: 0.05)
        let after = moved.velocity(at: 0)
        #expect(abs(before.dx - after.dx) < 1e-9 && abs(before.dy - after.dy) < 1e-9)
        #expect(moved.target == CGPoint(x: 140, y: 60))
    }

    @Test func `velocity comes from the recent samples`() {
        var tracker = VelocityTracker()
        tracker.add(CGPoint(x: 0, y: 0), at: 0)
        tracker.add(CGPoint(x: 10, y: 0), at: 0.05)
        tracker.add(CGPoint(x: 20, y: 10), at: 0.1)
        tracker.add(CGPoint(x: 30, y: 20), at: 0.15)
        let velocity = tracker.velocity(at: 0.15)
        #expect(abs(velocity.dx - 200) < 1e-6)
        #expect(abs(velocity.dy - 200) < 1e-6)
        // Resting longer than the window: no throw
        #expect(tracker.velocity(at: 0.5) == .zero)
    }
}

/// Pane resizing and collapsing, like a Mac sidebar
@Suite struct PaneLayoutTests {
    @Test func `resizes within its limits`() {
        var pane = PaneSize(default: 236, min: 180, max: 420)
        pane.drag(to: 300)
        #expect(pane.width == 300)
        pane.drag(to: 120)
        #expect(pane.width == 180)
        #expect(!pane.isCollapsed)
        pane.drag(to: 900)
        #expect(pane.width == 420)
    }

    @Test func `dragging well past the minimum collapses it, and back out opens it`() {
        var pane = PaneSize(default: 236, min: 180, max: 420)
        pane.drag(to: 260)
        pane.drag(to: 40)
        #expect(pane.isCollapsed)
        #expect(pane.shownWidth == 0)
        #expect(pane.width == 260)
        pane.drag(to: 100)
        #expect(!pane.isCollapsed)
        #expect(pane.width == 180)
    }

    @Test func `toggling keeps the width`() {
        var pane = PaneSize(default: 236, min: 180, max: 420)
        pane.toggle()
        #expect(pane.isCollapsed)
        pane.toggle()
        #expect(pane.shownWidth == 236)
    }
}
