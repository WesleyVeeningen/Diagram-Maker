import CoreGraphics
import DMRender

/// Offscreen entry points: no window, no layer. Export and the tests use these.
public enum DenseRender {
    /// The dense marks of `scene` as a transparent picture, `scale` pixels per point: drawn by
    /// Metal when this Mac has a device, by Core Graphics in parallel bands when it does not.
    /// nil when the scene has no dense marks. This is the hook export uses to place the dense
    /// layer in a PDF or SVG as an image, with the chrome and text still vector (§7.4).
    public static func layerImage(
        _ scene: Scene, scale: Double, renderer: MetalMarkRenderer? = .shared,
        threshold: Int = DenseMarks.threshold
    ) -> CGImage? {
        let marks = DenseMarks(scene, threshold: threshold)
        guard !marks.isEmpty else { return nil }
        if let renderer, let image = renderer.renderImage(scene, marks: marks, scale: scale) {
            return image
        }
        return TiledRenderer.renderImage(scene, marks: marks, scale: scale)
    }

    /// The whole scene as one picture, with the dense marks drawn by the dense backend and
    /// everything else by Core Graphics, in the order `renderImage` draws them. Same as
    /// `DMRender.renderImage` for a scene below the threshold.
    public static func renderImage(
        _ scene: Scene, scale: Double = 2, renderer: MetalMarkRenderer? = .shared,
        threshold: Int = DenseMarks.threshold
    ) -> CGImage? {
        let marks = DenseMarks(scene, threshold: threshold)
        guard !marks.isEmpty else { return DMRender.renderImage(scene, scale: scale) }
        guard let dense = layerImage(scene, scale: scale, renderer: renderer, threshold: threshold)
        else { return nil }
        let rest = marks.remainder(of: scene)

        let width = dense.width
        let height = dense.height
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.setShouldSmoothFonts(false)
        context.setAllowsFontSmoothing(false)
        context.interpolationQuality = .high
        context.saveGState()
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
        drawScene(rest, in: context, layers: .marks)
        context.restoreGState()
        // The dense picture is in pixels, top row first: draw it unflipped
        context.draw(dense, in: CGRect(x: 0, y: 0, width: width, height: height))
        context.saveGState()
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
        drawScene(rest, in: context, layers: .chrome)
        context.restoreGState()
        return context.makeImage()
    }
}
