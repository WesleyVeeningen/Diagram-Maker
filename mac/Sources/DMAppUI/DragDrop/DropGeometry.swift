import CoreGraphics

// Where a drop lands on screen (port of src/ui/dnd/geometry.ts). The views report their frames
// in the shell's coordinate space; these pure functions turn frames into insertion slots, find
// the target under the pointer and step through slots from the keyboard. Nothing here reads a
// view, so DropGeometryTests checks it with plain rectangles.

/// How a target takes pills
public enum SlotLayout: Hashable, Sendable {
    /// A horizontal shelf (Columns, Rows): a slot before each pill and one after the last
    case horizontal
    /// A vertical card list (Pages)
    case vertical
    /// A list that only adds at the end (Filters)
    case endOnly
    /// One slot for the whole target (an encoding, the data pane)
    case single
}

/// One drop target as laid out now
public struct TargetGeometry: Hashable, Sendable {
    public var target: DropTarget
    /// The area that accepts the pointer
    public var frame: CGRect
    /// The list the pills sit in. Usually smaller than `frame` (a shelf has its label first).
    public var listFrame: CGRect
    public var layout: SlotLayout
    /// The pills in the list, in order
    public var items: [CGRect]
    /// Keyboard order: Columns, Rows, Pages, Filters, the Marks card, the data pane
    public var order: Int

    public init(
        target: DropTarget, frame: CGRect, listFrame: CGRect? = nil, layout: SlotLayout,
        items: [CGRect] = [], order: Int
    ) {
        self.target = target
        self.frame = frame
        self.listFrame = listFrame ?? frame
        self.layout = layout
        self.items = items
        self.order = order
    }
}

/// A line segment: the insertion line to draw
public struct InsertionLine: Hashable, Sendable {
    public var from: CGPoint
    public var to: CGPoint
}

/// One place a pill can land
public struct Slot: Hashable, Sendable {
    public var target: DropTarget
    /// Insertion index over the list as it looks now. `nil` for single-slot targets and for
    /// "at the end" targets.
    public var index: Int?
    /// Where the slot is, for finding the nearest one
    public var point: CGPoint
    public var line: InsertionLine?
}

/// Half the gap between pills, so the line sits in the middle of the gap
private let halfGap: CGFloat = 3
private let pillHalf: CGFloat = 11

private func listSlots(_ geometry: TargetGeometry, vertical: Bool) -> [Slot] {
    let box = geometry.listFrame
    let items = geometry.items
    let target = geometry.target

    if vertical {
        guard !items.isEmpty else {
            return [Slot(target: target, index: 0, point: CGPoint(x: box.midX, y: box.midY))]
        }
        return (0...items.count).map { index in
            let y =
                index < items.count ? items[index].minY - halfGap : items[index - 1].maxY + halfGap
            return Slot(
                target: target, index: index, point: CGPoint(x: box.minX + 24, y: y),
                line: InsertionLine(
                    from: CGPoint(x: box.minX, y: y), to: CGPoint(x: box.maxX, y: y)))
        }
    }

    guard !items.isEmpty else {
        let x = box.minX + 10
        return [
            Slot(
                target: target, index: 0, point: CGPoint(x: x + 4, y: box.midY),
                line: InsertionLine(
                    from: CGPoint(x: x, y: box.midY - pillHalf),
                    to: CGPoint(x: x, y: box.midY + pillHalf)))
        ]
    }
    return (0...items.count).map { index in
        let rect = items[min(index, items.count - 1)]
        let x = index < items.count ? rect.minX - halfGap : rect.maxX + halfGap
        return Slot(
            target: target, index: index, point: CGPoint(x: x, y: rect.midY),
            line: InsertionLine(from: CGPoint(x: x, y: rect.minY), to: CGPoint(x: x, y: rect.maxY)))
    }
}

/// Every slot of a target, in order
public func slots(of geometry: TargetGeometry) -> [Slot] {
    switch geometry.layout {
    case .single:
        let frame = geometry.frame
        return [Slot(target: geometry.target, point: CGPoint(x: frame.midX, y: frame.midY))]
    case .horizontal:
        return listSlots(geometry, vertical: false)
    case .vertical:
        return listSlots(geometry, vertical: true)
    case .endOnly:
        // You can only add at the end, so offer just the last slot
        guard var last = listSlots(geometry, vertical: true).last else { return [] }
        last.index = nil
        return [last]
    }
}

public func nearestSlot(_ candidates: [Slot], to point: CGPoint) -> Slot? {
    candidates.min {
        hypot($0.point.x - point.x, $0.point.y - point.y)
            < hypot($1.point.x - point.x, $1.point.y - point.y)
    }
}

/// The target under a point. Targets can nest (an encoding inside the Marks card), so the
/// smallest one wins.
public func target(at point: CGPoint, in targets: [TargetGeometry]) -> TargetGeometry? {
    targets.filter { $0.frame.contains(point) }
        .min { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
}

/// Where a pointer drop would land: the target under the point and its nearest slot. This is
/// the one call the pointer gesture makes to find a slot, so a test can make the same call.
public func dropTarget(at point: CGPoint, in targets: [TargetGeometry]) -> Slot? {
    guard let geometry = target(at: point, in: targets) else { return nil }
    return nearestSlot(slots(of: geometry), to: point)
}

public enum ArrowKey: Sendable {
    case left, right, up, down
}

/// The next keyboard stop. Left and Right step through the slots one by one, crossing into the
/// next target at the ends. Up and Down jump between targets and land on their last slot,
/// because adding at the end is what you want most of the time. `targets` should already be
/// filtered to the ones the dragged item may go to.
public func nextKeyboardSlot(
    _ targets: [TargetGeometry], from current: (target: DropTarget, index: Int?)?, _ key: ArrowKey
) -> Slot? {
    let ordered = targets.sorted { $0.order < $1.order }
    let perTarget = ordered.map(slots(of:)).filter { !$0.isEmpty }
    guard !perTarget.isEmpty else { return nil }
    let count = perTarget.count
    let lastOf = { (index: Int) in perTarget[index][perTarget[index].count - 1] }

    guard let current,
        let at = perTarget.firstIndex(where: { $0[0].target == current.target })
    else {
        return key == .up || key == .left ? lastOf(count - 1) : lastOf(0)
    }
    switch key {
    case .down: return lastOf((at + 1) % count)
    case .up: return lastOf((at - 1 + count) % count)
    case .left, .right:
        let flat = perTarget.flatMap { $0 }
        let here = flat.firstIndex { $0.target == current.target && $0.index == current.index }
        let from = here ?? flat.firstIndex(of: lastOf(at))!
        let step = key == .right ? 1 : -1
        return flat[(from + step + flat.count) % flat.count]
    }
}
