import AppKit
import DMCore
import DMSpec
import Foundation
import Observation
import SwiftUI

/// The pill drag: our own gesture, not the system drag session (architecture §9).
///
/// - The pill tracks the pointer 1:1 from where it was grabbed.
/// - Targets light up from `canDrop`, and an insertion line shows the exact slot.
/// - On release the ghost settles with a critically damped spring that starts from the pointer's
///   velocity. A refused drop returns to its source the same way. Both can be grabbed again
///   mid-flight, from exactly where they are on screen.
///
/// The controller only calls model functions: `dropTarget(at:in:)` for the slot, `canDrop`
/// (through the session) for the verdict and `session.drop` to land. The views feed it
/// frames and pointer events, so a test drives the same object with points and times.
@Observable
public final class DragController {
    /// The coordinate space every frame and pointer location is in: the shell's root view
    nonisolated public static let space = "dm.shell"

    public let session: any ShellSession

    /// Reduce Motion: movement becomes a short fade
    public var reduceMotion = false

    /// The clock flights run on. A test passes its own.
    @ObservationIgnored public var now: () -> Double = { Date.timeIntervalSinceReferenceDate }

    // MARK: Geometry, reported by the views

    /// What a drop target view reported: its frames and the items in its list, in order
    struct TargetInfo {
        var frame: CGRect
        var listFrame: CGRect?
        var layout: SlotLayout
        var order: Int
        var items: [DragItem]
    }

    @ObservationIgnored private var targets: [DropTarget: TargetInfo] = [:]
    @ObservationIgnored private var itemFrames: [DragItem: CGRect] = [:]

    // MARK: State the views draw

    /// A pointer drag in progress
    public private(set) var drag: ActiveDrag?
    /// A keyboard move in progress
    public private(set) var keyboard: KeyboardMove?
    /// Ghosts that were let go and are on their way somewhere
    public private(set) var flights: [Flight] = []
    /// A view whose item should take focus (after a keyboard move, the pill in its new place)
    public var focusRequest: DragItem?
    /// A drop on Filters added this filter: the shell opens its dialog
    @ObservationIgnored public var onFilterAdded: ((Id) -> Void)?

    public init(session: any ShellSession) {
        self.session = session
    }

    // MARK: Geometry

    func register(_ target: DropTarget, frame: CGRect, layout: SlotLayout, order: Int) {
        var info =
            targets[target] ?? TargetInfo(frame: frame, layout: layout, order: order, items: [])
        info.frame = frame
        info.layout = layout
        info.order = order
        targets[target] = info
    }

    func registerList(_ target: DropTarget, frame: CGRect, items: [DragItem]) {
        guard var info = targets[target] else {
            targets[target] = TargetInfo(
                frame: frame, listFrame: frame, layout: .horizontal, order: 0, items: items)
            return
        }
        info.listFrame = frame
        info.items = items
        targets[target] = info
    }

    func unregister(_ target: DropTarget) {
        targets[target] = nil
    }

    /// A pill, filter or field row reports where it is. A flight landing on it follows it there.
    func setFrame(_ frame: CGRect, for item: DragItem) {
        itemFrames[item] = frame
        let time = now()
        for index in flights.indices
        where flights[index].lands == item && flights[index].kind != .fade {
            flights[index].retarget(to: frame.origin, at: time)
            scheduleLanding(flights[index])
        }
    }

    func frame(of item: DragItem) -> CGRect? {
        itemFrames[item]
    }

    /// Every target as laid out now
    public func geometries() -> [TargetGeometry] {
        targets.map { target, info in
            TargetGeometry(
                target: target, frame: info.frame, listFrame: info.listFrame, layout: info.layout,
                items: info.items.compactMap { itemFrames[$0] }, order: info.order)
        }
    }

    /// The slot under a point, if the item may go there
    public func slot(for item: DragItem, at point: CGPoint) -> (Slot, Verdict)? {
        guard let slot = dropTarget(at: point, in: geometries()) else { return nil }
        let verdict = session.verdict(item, on: slot.target)
        return verdict == .no ? nil : (slot, verdict)
    }

    // MARK: Pointer drag

    /// Pointer down on a source. Nothing moves until it travels a couple of points, so a click
    /// stays a click.
    public func press(_ item: DragItem, text: PillText, source: CGRect, at point: CGPoint) {
        guard drag == nil, keyboard == nil else { return }
        drag = ActiveDrag(
            item: item, text: text, source: source,
            grabOffset: CGSize(width: point.x - source.minX, height: point.y - source.minY),
            size: source.size, pointer: point, start: point)
        drag?.tracker.add(point, at: now())
    }

    /// The pointer moved. Returns false while it is still a press, not a drag.
    @discardableResult
    public func move(to point: CGPoint) -> Bool {
        guard var current = drag else { return false }
        current.pointer = point
        current.tracker.add(point, at: now())
        if !current.isLifted && hypot(point.x - current.start.x, point.y - current.start.y) >= 3 {
            current.isLifted = true
        }
        if current.isLifted, let (slot, verdict) = slot(for: current.item, at: point) {
            current.slot = slot
            current.verdict = verdict
        } else {
            current.slot = nil
            current.verdict = nil
        }
        drag = current
        return current.isLifted
    }

    /// The pointer came up. A press that never lifted is a click: nothing to settle.
    @discardableResult
    public func release(at point: CGPoint) -> DropOutcome? {
        move(to: point)
        guard let current = drag else { return nil }
        drag = nil
        guard current.isLifted else { return nil }

        let time = now()
        let velocity = current.tracker.velocity(at: time)
        let origin = current.ghostOrigin

        guard let slot = current.slot else {
            fly(current, from: origin, velocity: velocity, kind: .returning, at: time)
            return .refused
        }
        let outcome = land(current.item, on: slot, animated: !reduceMotion)
        filterAdded(current.item, outcome)
        switch outcome {
        case .refused:
            fly(current, from: origin, velocity: velocity, kind: .returning, at: time)
        case .accepted(let settle):
            if reduceMotion {
                fly(current, from: origin, velocity: .zero, kind: .fade, at: time)
            } else if let settle {
                let lands: DragItem =
                    switch settle {
                    case .pill(let id): .pill(id)
                    case .filter(let id): .filter(id)
                    }
                var landed = current
                landed.item = lands
                let destination =
                    itemFrames[lands]?.origin ?? estimatedOrigin(slot, size: current.size)
                fly(
                    landed, from: origin, to: destination, velocity: velocity, kind: .settling,
                    at: time)
            } else {
                // Taken off the sheet: it leaves where it was let go
                fly(current, from: origin, velocity: .zero, kind: .fade, at: time)
            }
        }
        return outcome
    }

    /// Escape during a pointer drag: back to the source
    public func cancelDrag() {
        guard let current = drag else { return }
        drag = nil
        guard current.isLifted else { return }
        fly(current, from: current.ghostOrigin, velocity: .zero, kind: .returning, at: now())
    }

    /// Grab a ghost mid-flight. It continues from where it is on screen, not from its target.
    public func grab(_ flightID: UUID, at point: CGPoint) {
        guard drag == nil, let index = flights.firstIndex(where: { $0.id == flightID }) else {
            return
        }
        let flight = flights.remove(at: index)
        let origin = flight.origin(at: now())
        let source = CGRect(origin: flight.returnOrigin, size: flight.size)
        drag = ActiveDrag(
            item: flight.lands, text: flight.text, source: source,
            grabOffset: CGSize(width: point.x - origin.x, height: point.y - origin.y),
            size: flight.size, pointer: point, start: point, isLifted: true)
        drag?.tracker.add(point, at: now())
    }

    /// Run the drop. A pointer drop lets the other pills on the shelf make room with a short
    /// ease-out; the ghost covers the dropped pill itself. Under Reduce Motion nothing moves:
    /// the ghost fades where it was let go and the shelf changes at once.
    private func land(_ item: DragItem, on slot: Slot, animated: Bool) -> DropOutcome {
        guard animated else {
            return withoutAnimation { session.drop(item, on: slot.target, slot: slot.index) }
        }
        return withAnimation(.easeOutToken(Tokens.Duration.fast)) {
            session.drop(item, on: slot.target, slot: slot.index)
        }
    }

    /// Where a pill dropped into a slot will probably sit, until its real frame arrives
    private func estimatedOrigin(_ slot: Slot, size: CGSize) -> CGPoint {
        if let line = slot.line, line.from.x == line.to.x {
            return CGPoint(x: line.from.x + 3, y: (line.from.y + line.to.y) / 2 - size.height / 2)
        }
        if let line = slot.line {
            return CGPoint(x: line.from.x, y: line.from.y + 3)
        }
        return CGPoint(x: slot.point.x - size.width / 2, y: slot.point.y - size.height / 2)
    }

    // MARK: Flights

    private func fly(
        _ drag: ActiveDrag, from origin: CGPoint, to destination: CGPoint? = nil,
        velocity: CGVector, kind: Flight.Kind, at time: Double
    ) {
        let home = itemFrames[drag.item]?.origin ?? drag.source.origin
        let target = destination ?? (kind == .returning ? home : origin)
        let flight = Flight(
            lands: drag.item, text: drag.text, size: drag.size, kind: kind,
            spring: Spring2D(
                from: origin, to: target, velocity: velocity, response: Tokens.settleResponse),
            start: time, returnOrigin: drag.source.origin)
        flights.removeAll { $0.lands == flight.lands }
        flights.append(flight)
        scheduleLanding(flight)
    }

    private func scheduleLanding(_ flight: Flight) {
        let remaining = max(0, flight.start + flight.duration - now())
        let id = flight.id
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(remaining))
            self?.landIfDone(id)
        }
    }

    private func landIfDone(_ id: UUID) {
        guard let flight = flights.first(where: { $0.id == id }),
            now() >= flight.start + flight.duration - 0.001
        else { return }
        flights.removeAll { $0.id == id }
    }

    /// Finish every flight now (tests, and closing the window)
    public func landAll() {
        flights.removeAll()
    }

    // MARK: What the views ask

    /// How a source (a field row, a pill, a filter) should look right now
    public func appearance(of item: DragItem) -> SourceAppearance {
        if let drag, drag.item == item, drag.isLifted { return .lifted }
        if let flight = flights.first(where: { $0.lands == item }) {
            return flight.kind == .settling
                ? .hidden : flight.kind == .returning ? .lifted : .normal
        }
        return .normal
    }

    /// How a drop target should look right now
    public func look(of target: DropTarget) -> TargetLook {
        if let drag, drag.isLifted {
            if drag.slot?.target == target { return .active }
            return .idle
        }
        if let keyboard, keyboard.slot?.target == target { return .active }
        return .idle
    }

    /// The insertion line to draw in a target, if the slot is in it
    public func insertionLine(in target: DropTarget) -> InsertionLine? {
        let slot = drag?.slot ?? keyboard?.slot
        guard let slot, slot.target == target else { return nil }
        return slot.line
    }

    // MARK: Keyboard move

    /// Space on a focused pill or field: pick it up. Arrow keys then step through the slots,
    /// Return or Space drops, Escape puts it back. Nothing animates.
    public func beginKeyboardMove(_ item: DragItem) {
        guard drag == nil, let sheet = session.activeSheet else { return }
        let home = homeOf(item, sheet)
        keyboard = KeyboardMove(item: item, home: home.map { ($0.target, $0.slot) })
        announce(
            "Picked up. Use the arrow keys to choose a place, Return to drop, Escape to cancel.")
    }

    public func moveKeyboard(_ key: ArrowKey) {
        guard var move = keyboard else { return }
        let allowed = geometries().filter { session.verdict(move.item, on: $0.target) != .no }
        let from = move.slot.map { ($0.target, $0.index) } ?? move.home
        guard let next = nextKeyboardSlot(allowed, from: from, key) else { return }
        move.slot = next
        keyboard = move
        announce(describe(next))
    }

    @discardableResult
    public func dropKeyboard() -> DropOutcome? {
        guard let move = keyboard else { return nil }
        keyboard = nil
        guard let slot = move.slot else { return nil }
        let outcome = withoutAnimation {
            session.drop(move.item, on: slot.target, slot: slot.index)
        }
        filterAdded(move.item, outcome)
        if case .accepted(let settle) = outcome {
            switch settle {
            case .pill(let id): focusRequest = .pill(id)
            case .filter(let id): focusRequest = .filter(id)
            case nil: break
            }
            announce(session.lastChange ?? "Dropped")
        }
        return outcome
    }

    private func filterAdded(_ item: DragItem, _ outcome: DropOutcome) {
        guard case .accepted(.filter(let id)?) = outcome else { return }
        if case .filter = item { return }
        onFilterAdded?(id)
    }

    public func cancelKeyboard() {
        guard keyboard != nil else { return }
        keyboard = nil
        announce("Cancelled")
    }

    private func describe(_ slot: Slot) -> String {
        guard let index = slot.index else { return slot.target.label }
        return "\(slot.target.label), position \(index + 1)"
    }

    private func announce(_ message: String) {
        NSAccessibility.post(
            element: NSApp as Any, notification: .announcementRequested,
            userInfo: [
                .announcement: message, .priority: NSAccessibilityPriorityLevel.high.rawValue,
            ])
    }
}

/// A pointer drag in progress
public struct ActiveDrag: Sendable {
    public var item: DragItem
    public var text: PillText
    /// Where it came from, to return to
    public var source: CGRect
    /// Where in the pill it was grabbed, so it doesn't jump to the pointer
    public var grabOffset: CGSize
    public var size: CGSize
    public var pointer: CGPoint
    public var start: CGPoint
    /// It moved far enough to be a drag rather than a click
    public var isLifted = false
    /// The slot it would land in. `nil` over nothing, or over a target that refuses it.
    public var slot: Slot?
    public var verdict: Verdict?
    var tracker = VelocityTracker()

    /// Top-left of the ghost: 1:1 with the pointer, from the grab point
    public var ghostOrigin: CGPoint {
        CGPoint(x: pointer.x - grabOffset.width, y: pointer.y - grabOffset.height)
    }
}

/// A keyboard move in progress
public struct KeyboardMove: Sendable {
    public var item: DragItem
    public var home: (target: DropTarget, index: Int?)?
    public var slot: Slot?
}

/// A ghost that was let go
public struct Flight: Identifiable, Sendable {
    public enum Kind: Sendable {
        /// Onto the pill or filter the drop made
        case settling
        /// Back to where it came from
        case returning
        /// Reduce Motion, or a pill taken off the sheet: it fades where it was let go
        case fade
    }

    public let id = UUID()
    /// The item it becomes when it lands (and is, if it's grabbed again)
    public var lands: DragItem
    public var text: PillText
    public var size: CGSize
    public var kind: Kind
    public var spring: Spring2D
    public var start: Double
    /// Where a refused drop would go back to
    public var returnOrigin: CGPoint

    /// How long it is in the air
    public var duration: Double {
        kind == .fade ? Tokens.Duration.fast : spring.settleTime
    }

    public func origin(at time: Double) -> CGPoint {
        kind == .fade ? spring.position(at: 0) : spring.position(at: time - start)
    }

    public func opacity(at time: Double) -> Double {
        guard kind == .fade else { return 1 }
        return max(0, 1 - (time - start) / Tokens.Duration.fast)
    }

    /// The tilt of a pill in flight (-1.5°) eases out as it closes on its target
    public func tilt(at time: Double) -> Double {
        guard kind != .fade else { return 0 }
        let here = origin(at: time)
        let distance = hypot(here.x - spring.target.x, here.y - spring.target.y)
        return -1.5 * min(1, distance / 24)
    }

    mutating func retarget(to target: CGPoint, at time: Double) {
        guard target != spring.target else { return }
        let elapsed = time - start
        spring = spring.retargeted(to: target, at: elapsed)
        start = time
    }
}

public enum SourceAppearance: Sendable {
    case normal
    /// Picked up: 40% in place while its ghost is out
    case lifted
    /// A ghost is landing on it: drawn by the ghost until it arrives
    case hidden

    var opacity: Double {
        switch self {
        case .normal: 1
        case .lifted: 0.4
        case .hidden: 0
        }
    }
}

public enum TargetLook: Sendable {
    case idle
    /// The slot is here: violet border, halo and insertion line
    case active
}
