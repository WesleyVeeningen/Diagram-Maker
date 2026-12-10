import AppKit
import CoreGraphics
import DMRender
import Metal
import QuartzCore

/// The dense marks of a chart on screen: a layer a chart view puts between its marks layer and
/// its chrome layer (docs/mac/architecture.md §9). The Core Graphics marks layer keeps the
/// background, gridlines, lines and every batch the dense backend doesn't take.
///
/// With a Metal device the marks go to a `CAMetalLayer`. Without one they are drawn by Core
/// Graphics in parallel bands off the main thread and land as the layer's contents when ready.
///
/// While a window is being resized the last picture is kept and scaled; the view asks for a
/// sharp frame when the resize ends.
@MainActor
public final class DenseMarksLayer {
    /// Add this to the view's layer, above the marks and under the chrome
    public let layer = CALayer()
    private let metalLayer: CAMetalLayer?
    private let imageLayer = CALayer()
    private let renderer: MetalMarkRenderer?
    private var generation = 0
    /// Whether a picture is showing that the next frame can scale
    private var hasPicture = false
    private var threshold: Int

    public init(
        renderer: MetalMarkRenderer? = .shared, threshold: Int = DenseMarks.threshold
    ) {
        self.renderer = renderer
        self.threshold = threshold
        let none: [String: any CAAction] = [
            "contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "frame": NSNull(),
            "drawableSize": NSNull(),
        ]
        layer.actions = none
        imageLayer.actions = none
        imageLayer.contentsGravity = .resize
        if let renderer {
            let metal = CAMetalLayer()
            metal.device = renderer.device
            metal.pixelFormat = MetalMarkRenderer.pixelFormat
            metal.framebufferOnly = true
            metal.isOpaque = false
            metal.actions = none
            // A resize scales the last drawable until a new one is drawn
            metal.contentsGravity = .resize
            layer.addSublayer(metal)
            metalLayer = metal
        } else {
            metalLayer = nil
            layer.addSublayer(imageLayer)
        }
        layer.isHidden = true
    }

    /// Whether this view draws dense marks with Metal
    public var usesMetal: Bool { metalLayer != nil }

    /// Draws the dense marks of `scene` and returns the scene the Core Graphics marks layer should
    /// draw: the same, with the dense batches taken out. A scene with none comes back as it was.
    /// During a live resize the picture is left alone (scaled by the layer), unless there is none.
    public func update(_ scene: Scene, scale: Double, liveResize: Bool) -> Scene {
        generation += 1
        selectedCache = nil
        let marks = DenseMarks(scene, threshold: threshold)
        guard !marks.isEmpty else {
            clear()
            return scene
        }
        let rest = marks.remainder(of: scene)
        if liveResize && hasPicture { return rest }

        layer.isHidden = false
        layer.contentsScale = CGFloat(scale)
        let size = MetalMarkRenderer.pixelSize(scene, scale: scale)
        if let renderer, let metalLayer {
            metalLayer.contentsScale = CGFloat(scale)
            metalLayer.drawableSize = CGSize(width: size.width, height: size.height)
            if let frame = renderer.makeFrame(scene, marks: marks, scale: scale),
                let drawable = metalLayer.nextDrawable()
            {
                renderer.draw(frame, to: drawable.texture) { $0.present(drawable) }
                hasPicture = true
            }
        } else {
            let mine = generation
            // `Scene` is Sendable: the bands run off the main actor and land here when done
            Task.detached(priority: .userInitiated) { [marks] in
                let image = TiledRenderer.renderImage(scene, marks: marks, scale: scale)
                await self.finish(image, generation: mine, scale: scale)
            }
        }
        return rest
    }

    private func finish(_ image: CGImage?, generation: Int, scale: Double) {
        guard generation == self.generation, let image else { return }
        imageLayer.contentsScale = CGFloat(scale)
        imageLayer.contents = image
        hasPicture = true
    }

    /// Nothing dense to show
    public func clear() {
        generation += 1
        hasPicture = false
        layer.isHidden = true
        imageLayer.contents = nil
    }

    /// The scene for the overlay layer: dense batches cut down to the hovered and selected marks.
    /// `hover` is the hit index's answer. The selection's marks are found once and kept until the
    /// next scene or a different selection, so a hover costs nothing proportional to the marks.
    public func overlayScene(
        _ scene: Scene, hover: MarkRef?, selection: [MarkKey], highlight: [MarkKey] = []
    ) -> Scene {
        let marks = DenseMarks(scene, threshold: threshold)
        guard !marks.isEmpty else { return scene }
        let keys = selection + highlight
        if selectedCache?.keys != keys {
            selectedCache = (keys, marks.indices(of: keys, in: scene))
        }
        return marks.overlay(of: scene, hover: hover, selected: selectedCache?.found ?? [:])
    }

    private var selectedCache: (keys: [MarkKey], found: [Int: [Int]])?

    /// `scene` without the dense marks `hidden` names (Hide). Core Graphics skips those itself.
    public func removing(_ hidden: [MarkKey], from scene: Scene) -> Scene {
        guard !hidden.isEmpty else { return scene }
        let marks = DenseMarks(scene, threshold: threshold)
        let found = marks.indices(of: hidden, in: scene)
        var scene = scene
        for (index, gone) in found where !gone.isEmpty {
            let drop = Set(gone)
            let batch = scene.marks[index]
            scene.marks[index] = batch.subset(
                (0..<batch.count).filter { !drop.contains($0) }, keepKeys: true)
        }
        return scene
    }

    /// Match the layer's size to the view's
    public func resize(to bounds: CGRect) {
        layer.frame = bounds
        metalLayer?.frame = layer.bounds
        imageLayer.frame = layer.bounds
    }
}
