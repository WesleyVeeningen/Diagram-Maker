import CoreGraphics
import DMRender
import Dispatch
import Foundation
import Synchronization

/// The dense marks drawn by Core Graphics in parallel bands: the fallback when there is no Metal
/// device (docs/mac/architecture.md §7.1). A band is a strip of the image, drawn on its own
/// thread into its own bitmap from only the marks that touch it.
public enum TiledRenderer {
    /// The dense marks as a transparent picture, `scale` pixels per point, top row first
    public static func renderImage(
        _ scene: Scene, marks: DenseMarks, scale: Double,
        bands: Int = ProcessInfo.processInfo.activeProcessorCount
    ) -> CGImage? {
        let size = MetalMarkRenderer.pixelSize(scene, scale: scale)
        guard !marks.isEmpty, let space = CGColorSpace(name: CGColorSpace.sRGB),
            let whole = CGContext(
                data: nil, width: size.width, height: size.height, bitsPerComponent: 8,
                bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        let dense = marks.onlyDense(of: scene)

        let bandCount = max(1, min(bands, size.height))
        let rowsPerBand = (size.height + bandCount - 1) / bandCount
        let pieces = Mutex<[Int: CGImage]>([:])
        DispatchQueue.concurrentPerform(iterations: bandCount) { band in
            let top = band * rowsPerBand
            let rows = min(rowsPerBand, size.height - top)
            guard rows > 0,
                let image = drawBand(dense, scale: scale, top: top, rows: rows, width: size.width)
            else { return }
            pieces.withLock { $0[band] = image }
        }
        let drawn = pieces.withLock { $0 }
        for (band, image) in drawn {
            let top = band * rowsPerBand
            // Bitmap rows run bottom to top here: the first band is the top of the picture
            let y = size.height - top - image.height
            whole.draw(image, in: CGRect(x: 0, y: y, width: size.width, height: image.height))
        }
        return whole.makeImage()
    }

    private static func drawBand(
        _ dense: Scene, scale: Double, top: Int, rows: Int, width: Int
    ) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: width, height: rows, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        // y down, in points, with the band's top at the origin
        context.translateBy(x: 0, y: CGFloat(rows))
        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
        context.translateBy(x: 0, y: -CGFloat(Double(top) / scale))

        let y0 = Double(top) / scale - 2
        let y1 = Double(top + rows) / scale + 2
        var band = dense
        band.marks = dense.marks.map { batch in
            var kept: [Int] = []
            for i in 0..<batch.count
            where Double(batch.by[i]) <= y1
                && Double(batch.by[i] + batch.bh[i]) >= y0
            {
                kept.append(i)
            }
            return batch.subset(kept, keepKeys: false)
        }
        drawScene(band, in: context, layers: .marks)
        return context.makeImage()
    }
}
