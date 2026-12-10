import CoreGraphics
import Observation

/// One side pane's width, resized and collapsed the way a Mac sidebar is: dragging the divider
/// resizes within its limits, dragging well past the minimum collapses it, and dragging back out
/// opens it again. The rule is pure, so PaneLayoutTests checks it without a window.
public struct PaneSize: Hashable, Sendable {
    public let minWidth: CGFloat
    public let maxWidth: CGFloat
    public let defaultWidth: CGFloat
    public private(set) var width: CGFloat
    public var isCollapsed = false

    public init(default defaultWidth: CGFloat, min minWidth: CGFloat, max maxWidth: CGFloat) {
        self.defaultWidth = defaultWidth
        self.minWidth = minWidth
        self.maxWidth = maxWidth
        self.width = defaultWidth
    }

    /// The width on screen: zero when collapsed
    public var shownWidth: CGFloat { isCollapsed ? 0 : width }

    /// The divider was dragged so the pane would be `proposed` wide. Below half the minimum it
    /// collapses (and keeps its last width for when it comes back); otherwise it is clamped.
    public mutating func drag(to proposed: CGFloat) {
        if proposed < minWidth / 2 {
            isCollapsed = true
            return
        }
        isCollapsed = false
        width = min(max(proposed, minWidth), maxWidth)
    }

    public mutating func toggle() {
        isCollapsed.toggle()
    }
}

/// The shell's panes: the data pane and the cards column
@Observable
public final class ShellLayout {
    public var dataPane = PaneSize(default: Tokens.Layout.dataPaneWidth, min: 180, max: 420)
    public var cards = PaneSize(default: Tokens.Layout.cardsWidth, min: 160, max: 360)
    /// Bumped by Edit ▸ Find (⌘F): the field search takes focus
    public var searchFocusRequest = 0

    public init() {}
}
