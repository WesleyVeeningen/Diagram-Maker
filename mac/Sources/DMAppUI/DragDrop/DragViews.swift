import AppKit
import SwiftUI

// The view side of the pill drag. These modifiers only report frames and pointer events to the
// DragController and draw what it says; every decision is the controller's.

extension EnvironmentValues {
    @Entry var dragController: DragController?
}

extension CoordinateSpaceProtocol where Self == NamedCoordinateSpace {
    nonisolated static var shell: NamedCoordinateSpace { .named(DragController.space) }
}

// MARK: Sources

/// Makes a view draggable as `item`: press feedback on pointer-down, a drag once it travels,
/// Space to pick it up from the keyboard. Its frame is reported so ghosts can land on it.
struct DragSource: ViewModifier {
    let item: DragItem
    let text: PillText
    /// Delete / Backspace on the focused item. `nil` = no delete.
    var onDelete: (() -> Void)?

    @Environment(\.dragController) private var controller
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frame: CGRect = .zero
    @State private var isPressed = false
    @FocusState private var isFocused: Bool

    func body(content: Content) -> some View {
        let appearance = controller?.appearance(of: item) ?? .normal
        let isKeyboardMoving = controller?.keyboard?.item == item
        content
            .environment(\.sourceIsFocused, isFocused || isKeyboardMoving)
            .scaleEffect(isPressed ? 0.97 : 1)
            .animation(.easeOutToken(0.1), value: isPressed)
            .opacity(appearance.opacity)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .shell)
            } action: { frame in
                self.frame = frame
                controller?.setFrame(frame, for: item)
            }
            .gesture(pointerGesture)
            .focusable()
            .focusEffectDisabled()
            .focused($isFocused)
            .onKeyPress(phases: .down) { press in handle(press) }
            .onChange(of: controller?.focusRequest) { _, request in
                if request == item {
                    isFocused = true
                    controller?.focusRequest = nil
                }
            }
            .onAppear {
                if controller?.focusRequest == item {
                    isFocused = true
                    controller?.focusRequest = nil
                }
            }
    }

    private var pointerGesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .shell)
            .onChanged { value in
                guard let controller else { return }
                controller.reduceMotion = reduceMotion
                if controller.drag == nil {
                    isPressed = true
                    controller.press(item, text: text, source: frame, at: value.startLocation)
                }
                if controller.move(to: value.location) { isPressed = false }
            }
            .onEnded { value in
                isPressed = false
                guard let controller else { return }
                if controller.release(at: value.location) == nil { isFocused = true }
            }
    }

    private func handle(_ press: KeyPress) -> KeyPress.Result {
        guard let controller else { return .ignored }
        let moving = controller.keyboard?.item == item
        switch press.key {
        case .space:
            if moving { controller.dropKeyboard() } else { controller.beginKeyboardMove(item) }
            return .handled
        case .return where moving:
            controller.dropKeyboard()
            return .handled
        case .escape:
            if moving {
                controller.cancelKeyboard()
                return .handled
            }
            if controller.drag != nil {
                controller.cancelDrag()
                return .handled
            }
            return .ignored
        case .leftArrow where moving:
            controller.moveKeyboard(.left)
        case .rightArrow where moving:
            controller.moveKeyboard(.right)
        case .upArrow where moving:
            controller.moveKeyboard(.up)
        case .downArrow where moving:
            controller.moveKeyboard(.down)
        case .delete, .deleteForward:
            guard let onDelete, !moving else { return .ignored }
            withoutAnimation(onDelete)
        default:
            return .ignored
        }
        return .handled
    }
}

extension EnvironmentValues {
    /// The enclosing drag source has keyboard focus (or is being moved from the keyboard)
    @Entry var sourceIsFocused = false
}

extension View {
    func dragSource(_ item: DragItem, text: PillText, onDelete: (() -> Void)? = nil) -> some View {
        modifier(DragSource(item: item, text: text, onDelete: onDelete))
    }
}

// MARK: Targets

/// Registers a drop target and draws its active state: the violet border, a 3 pt halo at 25%
/// and the insertion line. The look changes with no animation: it tracks the pointer.
struct DropTargetModifier: ViewModifier {
    let target: DropTarget
    let layout: SlotLayout
    let order: Int
    var radius: CGFloat = Tokens.Radius.panel
    /// Draw the border and halo (the data pane only takes pills back, quietly)
    var showsLook = true

    @Environment(\.dragController) private var controller

    func body(content: Content) -> some View {
        let active = showsLook && controller?.look(of: target) == .active
        content
            .overlay {
                if active {
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .strokeBorder(Theme.accentStrong, lineWidth: 1.5)
                        .background(
                            RoundedRectangle(cornerRadius: radius + 3, style: .continuous)
                                .stroke(Theme.accent.opacity(0.25), lineWidth: 3)
                                .padding(-1.5)
                        )
                        .allowsHitTesting(false)
                }
            }
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .shell)
            } action: { frame in
                controller?.register(target, frame: frame, layout: layout, order: order)
            }
            .onDisappear { controller?.unregister(target) }
    }
}

/// Marks the list inside a target: where its slots are measured, and its pills in order
struct DropListModifier: ViewModifier {
    let target: DropTarget
    let items: [DragItem]

    @Environment(\.dragController) private var controller

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .shell)
            } action: { frame in
                controller?.registerList(target, frame: frame, items: items)
            }
            .onChange(of: items) { _, items in
                if let frame = controller?.geometries().first(where: { $0.target == target })?
                    .listFrame
                {
                    controller?.registerList(target, frame: frame, items: items)
                }
            }
    }
}

extension View {
    func dropTarget(
        _ target: DropTarget, layout: SlotLayout, order: Int, radius: CGFloat = Tokens.Radius.panel,
        showsLook: Bool = true
    ) -> some View {
        modifier(
            DropTargetModifier(
                target: target, layout: layout, order: order, radius: radius, showsLook: showsLook))
    }

    func dropList(_ target: DropTarget, items: [DragItem]) -> some View {
        modifier(DropListModifier(target: target, items: items))
    }
}

// MARK: The layer above everything

/// Drawn over the whole shell: the insertion line, the pill under the pointer and the ghosts in
/// flight. Flights are positioned from their spring's closed form on every display frame, and
/// each one can be grabbed again.
struct DragLayer: View {
    let controller: DragController

    var body: some View {
        ZStack(alignment: .topLeading) {
            if let line = (controller.drag?.slot ?? controller.keyboard?.slot)?.line {
                InsertionLineShape(line: line)
                    .stroke(Theme.accentStrong, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .allowsHitTesting(false)
            }
            if !controller.flights.isEmpty {
                TimelineView(.animation) { context in
                    let time = context.date.timeIntervalSinceReferenceDate
                    ZStack(alignment: .topLeading) {
                        ForEach(controller.flights) { flight in
                            Ghost(text: flight.text, tilt: flight.tilt(at: time))
                                .opacity(flight.opacity(at: time))
                                .offset(x: flight.origin(at: time).x, y: flight.origin(at: time).y)
                                .gesture(regrab(flight))
                        }
                    }
                }
            }
            if let drag = controller.drag, drag.isLifted {
                Ghost(text: drag.text, tilt: -1.5)
                    .offset(x: drag.ghostOrigin.x, y: drag.ghostOrigin.y)
                    .allowsHitTesting(false)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func regrab(_ flight: Flight) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .shell)
            .onChanged { value in
                if controller.drag == nil { controller.grab(flight.id, at: value.startLocation) }
                controller.move(to: value.location)
            }
            .onEnded { value in controller.release(at: value.location) }
    }
}

/// A pill in flight: tilted, with the drag shadow (and a faint ring in dark mode, where a black
/// shadow alone disappears)
struct Ghost: View {
    let text: PillText
    let tilt: Double
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        PillChip(text: text)
            .overlay {
                if colorScheme == .dark {
                    RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                        .stroke(.white.opacity(0.08), lineWidth: 1)
                        .padding(-1)
                }
            }
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.9 : 0.08), radius: 2, y: 2)
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.6 : 0.28), radius: 14, y: 12)
            .rotationEffect(.degrees(tilt), anchor: .center)
            .accessibilityHidden(true)
    }
}

nonisolated struct InsertionLineShape: Shape {
    let line: InsertionLine

    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: line.from)
            path.addLine(to: line.to)
        }
    }
}
