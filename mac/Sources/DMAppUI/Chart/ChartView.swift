import AppKit
import DMCore
import DMRender
import DMRenderMetal
import DMSession
import DMSpec
import QuartzCore

/// The chart: an `NSView` with layers (architecture §9), drawn by the Core Graphics backend and,
/// for dense marks, the Metal one.
///
/// - marks: the background, gridlines and marks. Redrawn when the scene changes.
/// - dense: above a threshold the discs, squares and bars are drawn by Metal into this layer
///   (`DenseMarksLayer`), between the marks and the chrome, and the marks layer leaves them out.
/// - chrome: axes, headers, labels and legends, over the marks. Redrawn with the marks.
/// - overlay: the selection, a highlight and the hovered mark's 1.5 px ink outline. A hover, a
///   selection or a highlight redraws this layer only: no scene, no query.
///
/// Hide is a mask on the marks layer: the hidden marks are left out of the drawing and out of hit
/// testing, and the scene stays as it is.
///
/// A selection or highlight made with the pointer fades the overlay in 150 ms (opacity only); a
/// hover swaps at once, since it happens hundreds of times a session, and Escape clears at once:
/// keyboard actions never animate.
///
/// A new scene that shows other data crossfades in 150 ms (opacity only: marks never fly). A
/// resize, a change the keyboard made (undo draws from the cache in the same turn) and the first
/// draw swap at once.
public final class ChartView: NSView {
    /// The session's view of the sheet this chart draws
    public var sheetView: SheetView? {
        didSet {
            guard sheetView !== oldValue else { return }
            drawnRevision = nil
            hover = nil
            hoverRef = nil
            observing += 1
            observeScene(observing)
            observeSelection(observing)
            reportViewport()
        }
    }

    /// Where a new size or appearance goes: the session rebuilds the scene
    public var onViewport: ((Viewport) -> Void)?

    /// The right-click menu of a header, like Drill Down (#108)
    public var headerMenu: ((HeaderKey) -> NSMenu?)?

    let marksLayer = CALayer()
    let dense = DenseMarksLayer()
    let chromeLayer = CALayer()
    let overlayLayer = CALayer()
    let tooltip = ChartTooltipView()

    /// The hovered mark, by key
    public private(set) var hover: MarkKey?

    /// Marks another sheet or the legend points at: the rest dim on the overlay
    public var highlight: [MarkKey] = [] {
        didSet {
            guard highlight != oldValue else { return }
            drawOverlay(animated: shouldFade)
        }
    }

    /// Marks Hide took away: not drawn, not hit. Never a requery.
    public var hiddenMarks: [MarkKey] = [] {
        didSet {
            guard hiddenMarks != oldValue else { return }
            hiddenIDs = Set(hiddenMarks.map(keyID))
            if let hover, hiddenIDs.contains(keyID(hover)) { setHover(nil) }
            drawContent(animated: false)
            drawOverlay()
        }
    }

    private var hiddenIDs: Set<String> = []
    /// Where the hovered mark sits in the scene, for the dense layer's overlay
    private var hoverRef: MarkRef?
    private var drawnRevision: Int?
    private var observing = 0
    private var trackingArea: NSTrackingArea?

    static let crossfade = Tokens.Duration.fast

    public override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layerContentsRedrawPolicy = .never
        for sublayer in [marksLayer, chromeLayer, overlayLayer] {
            // Nothing moves on its own: a new size or new contents land at once
            sublayer.actions = [
                "contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "frame": NSNull(),
            ]
            // The view is flipped, so its layer's geometry is: "bottom" here is the top edge.
            // A bitmap that is briefly smaller than the view (mid-resize) hangs from the top.
            sublayer.contentsGravity = .bottomLeft
            sublayer.isGeometryFlipped = false
            layer?.addSublayer(sublayer)
            // The dense marks sit between the marks and the chrome
            if sublayer === marksLayer, let layer { layer.addSublayer(dense.layer) }
        }
        addSubview(tooltip)
        tooltip.isHidden = true
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Built in code") }

    public override var isFlipped: Bool { true }
    public override var wantsUpdateLayer: Bool { true }
    public override func updateLayer() {}

    // MARK: Size and appearance

    public override func layout() {
        super.layout()
        for sublayer in [marksLayer, chromeLayer, overlayLayer] { sublayer.frame = bounds }
        dense.resize(to: bounds)
        reportViewport()
    }

    public override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        reportViewport()
    }

    /// The dense layer was scaled while the window resized; a sharp frame replaces it now
    public override func viewDidEndLiveResize() {
        super.viewDidEndLiveResize()
        drawContent(animated: false)
    }

    public override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        drawContent(animated: false)
        drawOverlay()
    }

    var isDark: Bool {
        effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }

    private var scale: Double {
        Double(window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2)
    }

    private func reportViewport() {
        guard bounds.width >= 1, bounds.height >= 1 else { return }
        onViewport?(
            Viewport(width: Double(bounds.width), height: Double(bounds.height), dark: isDark))
    }

    // MARK: Observation

    // Two chains, one per sheet view (`observing` names it): the scene for the marks and chrome,
    // the selection for the overlay. Each re-registers only itself, so a run of new scenes (a
    // live resize) never piles up selection observers. A chain from an older view stops.

    private func observeScene(_ generation: Int) {
        guard observing == generation else { return }
        guard let sheetView else {
            clear()
            return
        }
        withObservationTracking {
            _ = sheetView.scene
            _ = sheetView.contentRevision
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in self?.observeScene(generation) }
        }
        let fresh = drawnRevision != nil && drawnRevision != sheetView.contentRevision
        drawContent(animated: fresh && shouldCrossfade)
        drawOverlay()
    }

    private func observeSelection(_ generation: Int) {
        guard let sheetView, observing == generation else { return }
        withObservationTracking {
            _ = sheetView.selection
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in self?.observeSelection(generation) }
        }
        drawOverlay(animated: shouldFade)
    }

    /// A pointer-made change fades; a key press or the first draw lands at once
    private var shouldFade: Bool {
        guard overlayLayer.contents != nil || hasPicks else { return false }
        return NSApp?.currentEvent?.type != .keyDown
    }

    private var hasPicks: Bool {
        !(sheetView?.selection.isEmpty ?? true) || !highlight.isEmpty
    }

    /// No crossfade while resizing, or for a change the keyboard made
    private var shouldCrossfade: Bool {
        !inLiveResize && NSApp?.currentEvent?.type != .keyDown
    }

    // MARK: Drawing

    private func clear() {
        marksLayer.contents = nil
        chromeLayer.contents = nil
        overlayLayer.contents = nil
        dense.clear()
        tooltip.isHidden = true
    }

    /// The marks and chrome layers from the current scene
    func drawContent(animated: Bool) {
        guard let sheetView, let scene = sheetView.scene else {
            marksLayer.contents = nil
            chromeLayer.contents = nil
            dense.clear()
            drawnRevision = sheetView?.contentRevision
            return
        }
        let scale = scale
        // The dense backend takes its marks first (Hide's marks are left out of it); Core Graphics
        // draws what is left
        let marksScene = dense.update(
            dense.removing(hiddenMarks, from: scene), scale: scale, liveResize: inLiveResize)
        let marks = layerImage(
            marksScene, scale: scale, layers: .marks,
            interaction: hiddenMarks.isEmpty ? nil : InteractionState(hidden: hiddenMarks))
        let chrome = layerImage(scene, scale: scale, layers: .chrome)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if animated {
            for sublayer in [marksLayer, chromeLayer] {
                sublayer.add(Self.fade(), forKey: "crossfade")
            }
        }
        for sublayer in [marksLayer, chromeLayer] { sublayer.contentsScale = CGFloat(scale) }
        marksLayer.contents = marks
        chromeLayer.contents = chrome
        CATransaction.commit()
        drawnRevision = sheetView.contentRevision
        updateAccessibility(scene)
        // The hovered mark may be gone; the outline follows the new scene
        if animated { hideTooltip() }
    }

    /// 150 ms, opacity only, the strong ease-out of the tokens: the new chart is there at once and
    /// the old one gives way
    static func fade() -> CATransition {
        let transition = CATransition()
        transition.type = .fade
        transition.duration = crossfade
        let p = Tokens.Easing.easeOut
        transition.timingFunction = CAMediaTimingFunction(
            controlPoints: Float(p[0]), Float(p[1]), Float(p[2]), Float(p[3]))
        return transition
    }

    /// What the overlay shows now
    var interaction: InteractionState {
        InteractionState(
            hover: hover, selection: sheetView?.selection ?? [], highlight: highlight,
            hidden: hiddenMarks)
    }

    /// The overlay layer: selection, highlight and hover. Never touches the other two.
    func drawOverlay(animated: Bool = false) {
        let image: CGImage?
        if let sheetView, let scene = sheetView.scene, hover != nil || hasPicks {
            // Dense batches are cut down to the marks that are hovered, selected or highlighted:
            // no scan of a million marks, and Core Graphics only draws those
            let overlay = dense.overlayScene(
                scene, hover: hoverRef, selection: sheetView.selection, highlight: highlight)
            image = layerImage(overlay, scale: scale, layers: .overlay, interaction: interaction)
        } else {
            image = nil
        }
        if image == nil, overlayLayer.contents == nil { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if animated { overlayLayer.add(Self.fade(), forKey: "dim") }
        overlayLayer.contentsScale = CGFloat(scale)
        overlayLayer.contents = image
        CATransaction.commit()
    }

    private func layerImage(
        _ scene: DMRender.Scene, scale: Double, layers: SceneLayers,
        interaction: InteractionState? = nil
    ) -> CGImage? {
        let width = max(1, Int((scene.width * scale).rounded()))
        let height = max(1, Int((scene.height * scale).rounded()))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        // y down, in points, as the scene is laid out
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
        drawScene(scene, in: context, interaction: interaction, layers: layers)
        return context.makeImage()
    }

    /// Drawn into a bitmap by `cacheDisplay` (offscreen snapshots), which reads `draw(_:)` and
    /// not layer contents: the same three layers, in order
    public override func draw(_ dirtyRect: NSRect) {
        guard let sheetView, let scene = sheetView.scene,
            let context = NSGraphicsContext.current?.cgContext
        else { return }
        drawScene(scene, in: context, interaction: interaction)
    }

    // MARK: Hover and selection

    public override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self)
        addTrackingArea(area)
        trackingArea = area
    }

    public override func mouseMoved(with event: NSEvent) {
        hover(at: convert(event.locationInWindow, from: nil))
    }

    public override func mouseExited(with event: NSEvent) {
        setHover(nil)
        // An analytics line's tooltip shows with no mark hovered, so setHover leaves it up
        hideTooltip()
    }

    public override var acceptsFirstResponder: Bool { true }

    public override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let point = convert(event.locationInWindow, from: nil)
        select(at: point, extending: event.modifierFlags.contains(.command))
    }

    public override func menu(for event: NSEvent) -> NSMenu? {
        let point = convert(event.locationInWindow, from: nil)
        guard case .header(let key)? = sheetView?.hitIndex?.hitTest(x: point.x, y: point.y)
        else { return super.menu(for: event) }
        return headerMenu?(key) ?? super.menu(for: event)
    }

    /// Escape clears the selection, at once
    public override func cancelOperation(_ sender: Any?) {
        guard let sheetView, !sheetView.selection.isEmpty else { return }
        clearSelection()
    }

    /// Takes the selection away with no fade, as a key press does
    public func clearSelection() {
        guard let sheetView else { return }
        sheetView.selection = []
        drawOverlay(animated: false)
    }

    /// The visible mark under a point, by its key: a hidden mark never catches the pointer
    func mark(at point: CGPoint) -> (ref: MarkRef, key: MarkKey)? {
        guard let sheetView, let scene = sheetView.scene else { return nil }
        let hiddenIDs = hiddenIDs
        let skip: ((MarkRef) -> Bool)? =
            hiddenIDs.isEmpty ? nil : { hiddenIDs.contains(keyID(scene.key(of: $0))) }
        guard
            case .mark(let ref)? = sheetView.hitIndex?.hitTest(
                x: point.x, y: point.y, skipping: skip)
        else { return nil }
        return (ref, scene.key(of: ref))
    }

    /// Hover a point: the outline and tooltip follow the mark under it
    public func hover(at point: CGPoint) {
        guard let (ref, key) = mark(at: point), let scene = sheetView?.scene else {
            setHover(nil)
            // Off the marks, a reference line, band or trend line shows its own tooltip
            if let sheetView,
                let annotation = hitAnnotation(sheetView.annotations, x: point.x, y: point.y)
            {
                tooltip.show(annotation.tooltip, color: annotation.color, near: point, in: bounds)
            } else {
                hideTooltip()
            }
            return
        }
        hoverRef = ref
        if key != hover { setHover(key) }
        tooltip.show(scene.tooltip(for: ref), color: scene.color(of: ref), near: point, in: bounds)
    }

    private func setHover(_ key: MarkKey?) {
        guard key != hover else { return }
        hover = key
        if key == nil {
            hoverRef = nil
            hideTooltip()
        }
        drawOverlay()
    }

    private func hideTooltip() {
        tooltip.hide()
    }

    /// A click picks the mark under it; ⌘-click adds or takes it away; a click on nothing clears
    public func select(at point: CGPoint, extending: Bool) {
        guard let sheetView else { return }
        guard let (_, key) = mark(at: point) else {
            if !extending { sheetView.selection = [] }
            return
        }
        if extending {
            if let index = sheetView.selection.firstIndex(of: key) {
                sheetView.selection.remove(at: index)
            } else {
                sheetView.selection.append(key)
            }
        } else {
            sheetView.selection = sheetView.selection == [key] ? [] : [key]
        }
    }

    // MARK: Accessibility

    private func updateAccessibility(_ scene: DMRender.Scene) {
        let count = scene.markCount
        let kind = scene.markType.rawValue
        setAccessibilityLabel(
            "\(kind.capitalized) chart, \(count) \(count == 1 ? "mark" : "marks")")
    }
}
