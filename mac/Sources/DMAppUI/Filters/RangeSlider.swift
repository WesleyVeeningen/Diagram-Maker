import DMCore
import DMSession
import DMSpec
import SwiftUI

// The two-thumb slider of a range filter. macOS has no such control, so it is drawn here, on the
// apple-design rules: a thumb follows the pointer 1:1 from where it was grabbed, gets press
// feedback on pointer-down and never animates while it tracks. The filter is written once, when
// the thumb is let go, like Tableau's slider, so a drag is exactly one undo step however long it
// takes. The numbers next to it follow the thumb the whole way.

/// The slider's numbers: the domain's bounds and the two thumbs, as positions on one line. Dates
/// are whole days since 1970, a datetime is seconds.
public struct RangeSliderState: Hashable, Sendable {
    public enum Thumb: Hashable, Sendable { case low, high }

    public let type: RangeType
    public let lower: Double
    public let upper: Double
    public private(set) var low: Double
    public private(set) var high: Double
    /// The thumb being dragged, and where it was grabbed relative to its centre
    public private(set) var dragging: (thumb: Thumb, offset: Double)?

    public static func == (a: Self, b: Self) -> Bool {
        a.type == b.type && a.lower == b.lower && a.upper == b.upper && a.low == b.low
            && a.high == b.high && a.dragging?.thumb == b.dragging?.thumb
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(lower)
        hasher.combine(upper)
        hasher.combine(low)
        hasher.combine(high)
    }

    /// `nil` when the domain has no bounds to slide between yet
    public init?(condition: RangeCondition, domain: FilterDomain, type: RangeType) {
        guard let lower = domain.min.flatMap({ Self.position($0, type) }),
            let upper = domain.max.flatMap({ Self.position($0, type) })
        else { return nil }
        self.type = type
        self.lower = lower
        self.upper = Swift.max(upper, lower)
        let from = condition.min.flatMap { Self.position($0, type) } ?? lower
        let to = condition.max.flatMap { Self.position($0, type) } ?? self.upper
        low = Self.clamp(from, lower, self.upper)
        high = Self.clamp(Swift.max(to, from), lower, self.upper)
    }

    /// Where a thumb sits, from 0 at the left end to 1 at the right
    public func fraction(_ thumb: Thumb) -> Double {
        guard upper > lower else { return thumb == .low ? 0 : 1 }
        return ((thumb == .low ? low : high) - lower) / (upper - lower)
    }

    /// One keyboard step or the rounding of a drag: a whole day for dates, a 1/100 of the span
    /// rounded to a tidy number otherwise
    public var step: Double {
        switch type {
        case .date: return 1
        case .datetime: return 86_400
        case .number:
            let span = upper - lower
            guard span > 0 else { return 1 }
            let raw = span / 100
            let magnitude = pow(10, floor(log10(raw)))
            return [1, 2, 5, 10].map { $0 * magnitude }.first { $0 >= raw } ?? raw
        }
    }

    /// Pointer-down on the track at `fraction` (0...1): takes the nearer thumb, keeping the offset
    /// from its centre so it doesn't jump to the pointer
    public mutating func begin(at fraction: Double) {
        let lowDistance = abs(fraction - self.fraction(.low))
        let highDistance = abs(fraction - self.fraction(.high))
        // On top of each other, the pointer's side decides: right takes the high thumb
        let thumb: Thumb =
            lowDistance < highDistance
                || (lowDistance == highDistance && fraction < self.fraction(.low))
            ? .low : .high
        dragging = (thumb, fraction - self.fraction(thumb))
    }

    /// The pointer moved to `fraction`. Thumbs never cross; values snap to the step.
    public mutating func drag(to fraction: Double) {
        guard let dragging else { return }
        let value = lower + (fraction - dragging.offset) * (upper - lower)
        set(dragging.thumb, to: value)
    }

    /// The pointer came up: the condition to write, or `nil` when nothing moved
    public mutating func end(_ original: RangeCondition) -> RangeCondition? {
        dragging = nil
        let next = condition(original)
        return next == original ? nil : next
    }

    /// An arrow key: one step, written straight away
    public mutating func nudge(_ thumb: Thumb, by steps: Double) {
        set(thumb, to: (thumb == .low ? low : high) + steps * step)
    }

    public mutating func set(_ thumb: Thumb, to value: Double) {
        let snapped = Self.clamp(lower + ((value - lower) / step).rounded() * step, lower, upper)
        switch thumb {
        case .low: low = Swift.min(snapped, high)
        case .high: high = Swift.max(snapped, low)
        }
    }

    /// The range this state keeps. A thumb at its end leaves that side open, so members that turn
    /// up later past the end are kept, like "At least" in Tableau.
    public func condition(_ original: RangeCondition) -> RangeCondition {
        var next = original
        next.min = low > lower ? bound(low) : nil
        next.max = high < upper ? bound(high) : nil
        return next
    }

    func bound(_ position: Double) -> RangeBound {
        switch type {
        case .number: .number(position)
        case .date: .text(JSString(CivilDate(daysSinceEpoch: Int(position)).iso))
        case .datetime: .text(JSString(Self.dateTime(position)))
        }
    }

    /// A thumb's value as the user reads it
    public func label(_ thumb: Thumb) -> String {
        let position = thumb == .low ? low : high
        switch type {
        case .number: return formatValue(.number(position))
        case .date: return CivilDate(daysSinceEpoch: Int(position)).iso
        case .datetime: return Self.dateTime(position).replacingOccurrences(of: "T", with: " ")
        }
    }

    static func position(_ scalar: Scalar, _ type: RangeType) -> Double? {
        switch (scalar, type) {
        case (.number(let value), .number): return value
        case (.string(let text), .date), (.string(let text), .datetime):
            let iso = text.string
            guard let date = CivilDate(iso: String(iso.prefix(10))) else { return nil }
            if type == .date { return Double(date.daysSinceEpoch) }
            var seconds = Double(date.daysSinceEpoch) * 86_400
            let clock = iso.dropFirst(11).split(separator: ":").compactMap { Double($0) }
            if clock.count >= 2 { seconds += clock[0] * 3600 + clock[1] * 60 }
            if clock.count >= 3 { seconds += clock[2] }
            return seconds
        default: return nil
        }
    }

    static func position(_ bound: RangeBound, _ type: RangeType) -> Double? {
        switch bound {
        case .number(let value): type == .number ? value : nil
        case .text(let text): position(.string(text), type)
        case .parameter: nil
        }
    }

    static func dateTime(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded(.down))
        let days = Int((Double(whole) / 86_400).rounded(.down))
        let rest = whole - days * 86_400
        let clock = String(format: "%02d:%02d:%02d", rest / 3600, rest % 3600 / 60, rest % 60)
        return "\(CivilDate(daysSinceEpoch: days).iso)T\(clock)"
    }

    static func clamp(_ value: Double, _ lower: Double, _ upper: Double) -> Double {
        Swift.min(Swift.max(value, lower), upper)
    }
}

/// The slider itself: a hairline track, the kept span in the accent, two thumbs and the two
/// values under it. `commit` runs once per drag, and once per arrow key.
struct RangeSlider: View {
    let condition: RangeCondition
    let domain: FilterDomain
    let type: RangeType
    let commit: (RangeCondition) -> Void

    /// While a drag is going on, the state on screen; otherwise it follows `condition`
    @State private var live: RangeSliderState?
    @State private var width: CGFloat = 1
    @FocusState private var focused: RangeSliderState.Thumb?

    private static let thumbSize: CGFloat = 14

    var body: some View {
        if let state = live ?? RangeSliderState(condition: condition, domain: domain, type: type) {
            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                track(state)
                HStack {
                    Text(state.label(.low))
                    Spacer(minLength: Tokens.space[4])
                    Text(state.label(.high))
                }
                .font(.ui(Tokens.FontSize.sm))
                .monospacedDigit()
                .foregroundStyle(Theme.ink2)
                .lineLimit(1)
            }
            .accessibilityElement(children: .contain)
        } else {
            Text(describeCondition(.range(condition)))
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink2)
        }
    }

    private func track(_ state: RangeSliderState) -> some View {
        let size = Self.thumbSize
        return ZStack(alignment: .leading) {
            Capsule().fill(Theme.ruleStrong).frame(height: 3)
            Capsule().fill(Theme.accentStrong)
                .frame(
                    width: max(0, (state.fraction(.high) - state.fraction(.low)) * width), height: 3
                )
                .offset(x: state.fraction(.low) * width)
            thumb(.low, state)
            thumb(.high, state)
        }
        .padding(.horizontal, size / 2)
        .frame(height: size + 4)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width - size
        } action: {
            width = max($0, 1)
        }
        .contentShape(Rectangle())
        .gesture(dragGesture(state))
    }

    private func thumb(_ which: RangeSliderState.Thumb, _ state: RangeSliderState) -> some View {
        let size = Self.thumbSize
        let pressed = state.dragging?.thumb == which
        return Circle()
            .fill(Theme.canvas)
            .overlay(Circle().strokeBorder(Theme.accentStrong, lineWidth: 1.5))
            .frame(width: size, height: size)
            // Press feedback on pointer-down; no animation while it tracks the pointer
            .scaleEffect(pressed ? 0.92 : 1)
            .animation(.easeOutToken(0.1), value: pressed)
            .focusRing(focused == which, radius: size / 2)
            .offset(x: state.fraction(which) * width - size / 2)
            .focusable()
            .focusEffectDisabled()
            .focused($focused, equals: which)
            .onKeyPress(.leftArrow) { nudge(which, by: -1) }
            .onKeyPress(.rightArrow) { nudge(which, by: 1) }
            .accessibilityElement()
            .accessibilityLabel(which == .low ? "Minimum" : "Maximum")
            .accessibilityValue(state.label(which))
            .accessibilityAdjustableAction { direction in
                _ = nudge(which, by: direction == .increment ? 1 : -1)
            }
    }

    private func dragGesture(_ state: RangeSliderState) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                var next = live ?? state
                if next.dragging == nil {
                    next.begin(at: fraction(value.startLocation.x))
                }
                next.drag(to: fraction(value.location.x))
                withoutAnimation { live = next }
            }
            .onEnded { _ in
                guard var next = live else { return }
                let written = next.end(condition)
                live = nil
                if let written { commit(written) }
            }
    }

    private func fraction(_ x: CGFloat) -> Double {
        Double((x - Self.thumbSize / 2) / width)
    }

    private func nudge(_ which: RangeSliderState.Thumb, by steps: Double) -> KeyPress.Result {
        guard var state = RangeSliderState(condition: condition, domain: domain, type: type)
        else { return .ignored }
        state.nudge(which, by: steps)
        let next = state.condition(condition)
        if next != condition { withoutAnimation { commit(next) } }
        return .handled
    }
}
