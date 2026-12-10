import AppKit
import DMRender

/// The hovered mark's tooltip: its title with the series colour, then a line per field.
///
/// Hover happens hundreds of times a session, so it barely animates: the first tooltip fades in
/// over 125 ms (opacity only, no delay), moving to the next mark swaps the text at once, and it
/// goes away at once. With Reduce Motion it appears at once too.
final class ChartTooltipView: NSView {
    private var tooltip: Tooltip?
    private var swatch: NSColor = .clear
    private var lines: [(label: NSAttributedString, value: NSAttributedString)] = []
    private var title = NSAttributedString()

    static let padding: CGFloat = 8
    static let lineGap: CGFloat = 3
    static let columnGap: CGFloat = 12
    static let pointerOffset = CGSize(width: 14, height: 16)
    static let fadeIn = 0.125

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.cornerRadius = Tokens.Radius.control
        layer?.cornerCurve = .continuous
        layer?.borderWidth = 1
        layer?.actions = ["position": NSNull(), "bounds": NSNull()]
        setAccessibilityElement(false)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Built in code") }

    override var isFlipped: Bool { true }

    // The pointer stays the chart's: the tooltip never takes a hover or a click
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func updateLayer() {
        layer?.backgroundColor = Theme.color(\.raised, in: effectiveAppearance).cgColor
        layer?.borderColor = Theme.color(\.ruleStrong, in: effectiveAppearance).cgColor
    }

    override var wantsUpdateLayer: Bool { false }

    func show(_ tooltip: Tooltip, color css: String, near point: CGPoint, in bounds: CGRect) {
        let wasHidden = isHidden
        if tooltip != self.tooltip {
            self.tooltip = tooltip
            swatch =
                CSSColor(css).map {
                    let c = $0.components
                    return NSColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: c.a)
                } ?? .clear
            layoutText()
            needsDisplay = true
        }
        place(near: point, in: bounds)
        guard wasHidden else { return }
        isHidden = false
        layer?.backgroundColor = Theme.color(\.raised, in: effectiveAppearance).cgColor
        layer?.borderColor = Theme.color(\.ruleStrong, in: effectiveAppearance).cgColor
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            alphaValue = 1
        } else {
            alphaValue = 0
            NSAnimationContext.runAnimationGroup { context in
                context.duration = Self.fadeIn
                let p = Tokens.Easing.easeOut
                context.timingFunction = CAMediaTimingFunction(
                    controlPoints: Float(p[0]), Float(p[1]), Float(p[2]), Float(p[3]))
                animator().alphaValue = 1
            }
        }
    }

    func hide() {
        guard !isHidden else { return }
        isHidden = true
        alphaValue = 1
        tooltip = nil
    }

    private func layoutText() {
        guard let tooltip else { return }
        let ink = Theme.color(\.ink1, in: effectiveAppearance)
        let ink2 = Theme.color(\.ink2, in: effectiveAppearance)
        title = NSAttributedString(
            string: tooltip.title,
            attributes: [
                .font: NSFont.systemFont(ofSize: Tokens.FontSize.sm, weight: .semibold),
                .foregroundColor: ink,
            ])
        let digits = NSFont.monospacedDigitSystemFont(ofSize: Tokens.FontSize.sm, weight: .regular)
        lines = tooltip.rows.map { row in
            (
                NSAttributedString(
                    string: row.label,
                    attributes: [
                        .font: NSFont.systemFont(ofSize: Tokens.FontSize.sm),
                        .foregroundColor: ink2,
                    ]),
                NSAttributedString(
                    string: row.value, attributes: [.font: digits, .foregroundColor: ink])
            )
        }
        setFrameSize(contentSize)
    }

    private var swatchWidth: CGFloat { 8 + Tokens.space[3] }

    private var contentSize: CGSize {
        let labelWidth = lines.map { $0.label.size().width }.max() ?? 0
        let valueWidth = lines.map { $0.value.size().width }.max() ?? 0
        let rowsWidth = lines.isEmpty ? 0 : labelWidth + Self.columnGap + valueWidth
        let width = max(swatchWidth + title.size().width, rowsWidth)
        var height = title.size().height
        for line in lines { height += Self.lineGap + line.value.size().height }
        if !lines.isEmpty { height += Self.lineGap }
        return CGSize(
            width: ceil(width + 2 * Self.padding), height: ceil(height + 2 * Self.padding))
    }

    /// Below and right of the pointer; flipped to the other side where it would leave the chart
    private func place(near point: CGPoint, in bounds: CGRect) {
        let size = frame.size
        var x = point.x + Self.pointerOffset.width
        var y = point.y + Self.pointerOffset.height
        if x + size.width > bounds.maxX - 4 { x = point.x - Self.pointerOffset.width - size.width }
        if y + size.height > bounds.maxY - 4 {
            y = point.y - Self.pointerOffset.height - size.height
        }
        setFrameOrigin(CGPoint(x: max(bounds.minX + 4, x), y: max(bounds.minY + 4, y)))
    }

    override func draw(_ dirtyRect: NSRect) {
        var y = Self.padding
        let swatchRect = CGRect(
            x: Self.padding, y: y + (title.size().height - 8) / 2, width: 8, height: 8)
        swatch.setFill()
        NSBezierPath(roundedRect: swatchRect, xRadius: 2, yRadius: 2).fill()
        title.draw(at: CGPoint(x: Self.padding + swatchWidth, y: y))
        y += title.size().height + Self.lineGap
        let labelWidth = lines.map { $0.label.size().width }.max() ?? 0
        for line in lines {
            y += Self.lineGap
            line.label.draw(at: CGPoint(x: Self.padding, y: y))
            line.value.draw(at: CGPoint(x: Self.padding + labelWidth + Self.columnGap, y: y))
            y += line.value.size().height
        }
    }
}
