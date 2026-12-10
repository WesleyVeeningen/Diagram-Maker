import DMCalc
import DMCore
import DMSession
import DMSpec
import SwiftUI

// The parameter controls beside the sheet (port of src/ui/data-pane/ParameterControls.tsx): a card
// per parameter with a slider for a number range, a list, a true / false switch, or a box to type
// in, as `controlFor` picks. A new value goes through `allowedValue`, then is one spec change and
// one undo step; the session recompiles the view on its own. A slider drag keeps its value here
// while the pointer is down and writes once, when it is let go, like the range filter's slider.

/// The slider's numbers: the range's ends, the step and where the thumb is
public struct ParameterSliderState: Hashable, Sendable {
    public let parameter: Parameter
    public let lower: Double
    public let upper: Double
    public private(set) var value: Double
    /// Where the thumb was grabbed relative to its centre, while it is dragged
    public private(set) var grabOffset: Double?

    /// `nil` unless the parameter is a number with both ends of its range set
    public init?(_ parameter: Parameter) {
        guard controlFor(parameter) == .slider,
            case .range(.number(let lower)?, .number(let upper)?, _) = parameter.allowed
        else { return nil }
        self.parameter = parameter
        self.lower = lower
        self.upper = Swift.max(upper, lower)
        if case .number(let current) = parameter.value {
            value = Swift.min(Swift.max(current, lower), self.upper)
        } else {
            value = lower
        }
    }

    /// From 0 at the left end to 1 at the right
    public var fraction: Double {
        upper > lower ? (value - lower) / (upper - lower) : 0
    }

    public var isDragging: Bool { grabOffset != nil }

    /// Pointer-down at `fraction`: a press on the thumb keeps the offset so it doesn't jump; a
    /// press on the track takes the thumb there
    public mutating func begin(at fraction: Double) {
        let offset = fraction - self.fraction
        grabOffset = abs(offset) < 0.04 ? offset : 0
        drag(to: fraction)
    }

    /// The pointer moved: the value snaps onto the parameter's steps and range
    public mutating func drag(to fraction: Double) {
        let raw = lower + (fraction - (grabOffset ?? 0)) * (upper - lower)
        set(raw)
    }

    /// The pointer came up: the value to write, or `nil` when it is where it started
    public mutating func end() -> Scalar? {
        grabOffset = nil
        let next = Scalar.number(value)
        // Not a ternary: `nil` there would read as Scalar's own nil literal, `.null`
        if next == parameter.value { return Optional.none }
        return next
    }

    /// An arrow key: one step (the range's, or a hundredth of it)
    public mutating func nudge(by steps: Double) {
        set(value + steps * step)
    }

    public var step: Double {
        if case .range(_, _, let step?) = parameter.allowed { return step }
        if parameter.dataType == .integer { return 1 }
        return niceStep((upper - lower) / 100)
    }

    private mutating func set(_ raw: Double) {
        var clamped = Swift.min(Swift.max(raw, lower), upper)
        // A whole-number parameter only takes whole numbers; halves go up, like Math.round
        if parameter.dataType == .integer { clamped = (clamped + 0.5).rounded(.down) }
        if case .success(.number(let snapped)) = allowedValue(parameter, .number(clamped)) {
            value = snapped
        } else {
            value = clamped
        }
    }

    /// The value as the card shows it
    public var label: String { displayValue(parameter, .number(value)) }
}

/// The column of cards, as wide as the cards column. Nothing when the workbook has none.
struct ParameterControlColumn: View {
    let editor: DataPaneEditor
    let parameters: [Parameter]

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(parameters, id: \.id) { parameter in
                    ParameterCard(parameter: parameter) { value in
                        editor.setParameterValue(parameter.id, value)
                    } edit: {
                        editor.editParameter(parameter.id)
                    }
                    Rule()
                }
            }
        }
        .frame(width: Tokens.Layout.cardsWidth)
        .background(Theme.panel)
        .overlay(alignment: .leading) { Rule(vertical: true) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Parameters")
    }
}

/// One parameter: its name and its control
struct ParameterCard: View {
    let parameter: Parameter
    /// Writes a value; false when it isn't allowed
    let commit: (Scalar) -> Bool
    var edit: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            HStack(spacing: Tokens.space[3]) {
                Text(parameter.name.string)
                    .font(.ui(Tokens.FontSize.sm, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
            }
            switch controlFor(parameter) {
            case .slider: ParameterSlider(parameter: parameter, commit: { _ = commit($0) })
            case .list: listControl
            case .toggle: toggleControl
            case .input: ParameterInput(parameter: parameter, commit: commit)
            }
        }
        .padding(Tokens.space[5])
        .frame(maxWidth: .infinity, alignment: .leading)
        .contextMenu {
            if let edit { Button("Edit Parameter…", action: edit) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(parameter.name.string) control")
    }

    private var listControl: some View {
        let values: [ParameterListValue] =
            if case .list(let values) = parameter.allowed { values } else { [] }
        let index = values.firstIndex { $0.value == parameter.value }
        return Picker(
            parameter.name.string,
            selection: Binding(
                get: { index ?? -1 },
                set: { picked in
                    if values.indices.contains(picked) { _ = commit(values[picked].value) }
                })
        ) {
            if index == nil { Text(displayValue(parameter)).tag(-1) }
            ForEach(Array(values.enumerated()), id: \.offset) { offset, entry in
                Text(displayValue(parameter, entry.value)).tag(offset)
            }
        }
        .labelsHidden()
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var toggleControl: some View {
        Picker(
            parameter.name.string,
            selection: Binding(
                get: {
                    parameter.value == .bool(true) ? 1 : parameter.value == .bool(false) ? 0 : -1
                },
                set: { picked in _ = commit(.bool(picked == 1)) })
        ) {
            Text("True").tag(1)
            Text("False").tag(0)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
    }
}

/// A box to type a value in. It is checked on Return or when the box loses focus; Escape puts
/// back the current value.
struct ParameterInput: View {
    let parameter: Parameter
    let commit: (Scalar) -> Bool

    @State private var draft: String?
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[2]) {
            TextField(
                parameter.name.string,
                text: Binding(get: { draft ?? displayValue(parameter) }, set: { draft = $0 })
            )
            .labelsHidden()
            .focused($focused)
            .onSubmit(write)
            .onExitCommand {
                draft = nil
                error = nil
            }
            .onChange(of: focused) { _, now in if !now { write() } }
            .onChange(of: parameter.value) { draft = nil }
            if let error {
                Text(error)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.statusCritical)
            }
        }
    }

    private func write() {
        guard let typed = draft else { return }
        let checked = parseParameterInput(parameter, typed).flatMap { allowedValue(parameter, $0) }
        switch checked {
        case .failure(let problem):
            error = problem.message
        case .success(let value):
            error = nil
            draft = nil
            if value != parameter.value { _ = commit(value) }
        }
    }
}

/// A one-thumb slider. The thumb follows the pointer 1:1 from where it was grabbed and gets press
/// feedback on pointer-down; the value under it follows along. Nothing is written until the
/// pointer comes up, so a drag is exactly one undo step however long it takes.
struct ParameterSlider: View {
    let parameter: Parameter
    let commit: (Scalar) -> Void

    /// While a drag is going on, the state on screen; otherwise it follows the parameter
    @State private var live: ParameterSliderState?
    @FocusState private var focused: Bool

    private static let thumbSize: CGFloat = 14

    var body: some View {
        if let state = live ?? ParameterSliderState(parameter) {
            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                track(state)
                HStack {
                    Text(displayValue(parameter, .number(state.lower)))
                        .foregroundStyle(Theme.ink3)
                    Spacer(minLength: Tokens.space[3])
                    Text(state.label)
                        .font(.ui(Tokens.FontSize.sm, weight: .semibold))
                        .foregroundStyle(Theme.ink1)
                    Spacer(minLength: Tokens.space[3])
                    Text(displayValue(parameter, .number(state.upper)))
                        .foregroundStyle(Theme.ink3)
                }
                .font(.ui(Tokens.FontSize.sm))
                .monospacedDigit()
                .lineLimit(1)
            }
        }
    }

    // The width is read during layout and never stored: writing it to state from a geometry
    // callback re-lays the track out, and on a 1x display the rounding can keep that going forever
    private func track(_ state: ParameterSliderState) -> some View {
        let size = Self.thumbSize
        return GeometryReader { geometry in
            let width = max(geometry.size.width - size, 1)
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.ruleStrong).frame(height: 3)
                Capsule().fill(Theme.accentStrong)
                    .frame(width: max(0, state.fraction * width), height: 3)
                Circle()
                    .fill(Theme.canvas)
                    .overlay(Circle().strokeBorder(Theme.accentStrong, lineWidth: 1.5))
                    .frame(width: size, height: size)
                    // Press feedback on pointer-down; no animation while it tracks the pointer
                    .scaleEffect(state.isDragging ? 0.92 : 1)
                    .animation(.easeOutToken(0.1), value: state.isDragging)
                    .focusRing(focused, radius: size / 2)
                    .offset(x: state.fraction * width - size / 2)
            }
            .padding(.horizontal, size / 2)
            .frame(width: geometry.size.width, height: geometry.size.height)
            .contentShape(Rectangle())
            .gesture(drag(state, width: width))
        }
        .frame(height: size + 4)
        .focusable()
        .focusEffectDisabled()
        .focused($focused)
        .onKeyPress(.leftArrow) { nudge(-1) }
        .onKeyPress(.rightArrow) { nudge(1) }
        .accessibilityElement()
        .accessibilityLabel(parameter.name.string)
        .accessibilityValue(state.label)
        .accessibilityAdjustableAction { direction in
            _ = nudge(direction == .increment ? 1 : -1)
        }
    }

    private func drag(_ state: ParameterSliderState, width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                var next = live ?? state
                if !next.isDragging {
                    next.begin(at: fraction(value.startLocation.x, width))
                }
                next.drag(to: fraction(value.location.x, width))
                withoutAnimation { live = next }
            }
            .onEnded { _ in
                guard var next = live else { return }
                let written = next.end()
                live = nil
                if let written { commit(written) }
            }
    }

    private func fraction(_ x: CGFloat, _ width: CGFloat) -> Double {
        Double((x - Self.thumbSize / 2) / width)
    }

    private func nudge(_ steps: Double) -> KeyPress.Result {
        guard var state = ParameterSliderState(parameter) else { return .ignored }
        state.nudge(by: steps)
        if let written = state.end() { withoutAnimation { commit(written) } }
        return .handled
    }
}
