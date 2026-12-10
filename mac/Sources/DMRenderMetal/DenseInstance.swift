import DMRender

/// One mark as the GPU reads it. 32 bytes, laid out as `Instance` in the shader.
struct DenseInstance {
    /// x, y, width, height in points
    var rect: SIMD4<Float>
    /// Corner radii in 1/256 pt: top left, top right, bottom right, bottom left
    var radii: SIMD4<UInt16>
    var color: UInt32
    /// 0 a rounded rectangle, 1 a disc
    var kind: UInt32

    static let discKind: UInt32 = 1
}

/// What one batch needs besides its instances
struct DenseBatchStyle {
    /// The outline as a premultiplied colour, and its width in points (0 for none)
    var stroke: SIMD4<Float>
    var strokeWidth: Float
}

extension DenseInstance {
    /// The instances of one batch, in batch order. `batch` is dense-eligible (`DenseMarks`).
    /// What Core Graphics does is copied: a rectangle with an outline is filled inset by half the
    /// outline, and corners that don't fit the mark are scaled down together.
    static func instances(of batch: MarkBatch) -> [DenseInstance] {
        let n = batch.count
        var out: [DenseInstance] = []
        out.reserveCapacity(n)
        switch batch.kind {
        case .circle:
            for i in 0..<n {
                out.append(
                    DenseInstance(
                        rect: SIMD4(batch.bx[i], batch.by[i], batch.bw[i], batch.bh[i]),
                        radii: .zero, color: batch.color[i], kind: discKind))
            }
        case .symbol:
            // Squares only: the side is the square root of the area, centred on the bounds
            for i in 0..<n {
                let side = batch.size[i].squareRoot()
                let cx = batch.bx[i] + batch.bw[i] / 2
                let cy = batch.by[i] + batch.bh[i] / 2
                out.append(
                    DenseInstance(
                        rect: SIMD4(cx - side / 2, cy - side / 2, side, side), radii: .zero,
                        color: batch.color[i], kind: 0))
            }
        case .rect:
            let inset = batch.outline == nil ? Float(0) : Float(batch.outlineWidth) / 2
            let hasRadii = !batch.radii.isEmpty
            for i in 0..<n {
                var x = batch.px[i]
                var y = batch.py[i]
                var w = batch.pw[i]
                var h = batch.ph[i]
                if inset > 0 {
                    if w <= 2 * inset || h <= 2 * inset { continue }
                    x += inset
                    y += inset
                    w -= 2 * inset
                    h -= 2 * inset
                }
                var radii = SIMD4<UInt16>.zero
                if hasRadii, !batch.radii[i].isZero, min(w, h) >= 3 {
                    radii = Self.packed(batch.radii[i], inset: inset, width: w, height: h)
                }
                out.append(
                    DenseInstance(
                        rect: SIMD4(x, y, w, h), radii: radii, color: batch.color[i], kind: 0))
            }
        case .text, .point:
            break
        }
        return out
    }

    private static func packed(
        _ r: CornerRadii, inset: Float, width: Float, height: Float
    ) -> SIMD4<UInt16> {
        var tl = max(0, Float(r.topLeft) - inset)
        var tr = max(0, Float(r.topRight) - inset)
        var br = max(0, Float(r.bottomRight) - inset)
        var bl = max(0, Float(r.bottomLeft) - inset)
        let scale = min(
            1, width / max(tl + tr, 1e-9), width / max(bl + br, 1e-9),
            height / max(tl + bl, 1e-9), height / max(tr + br, 1e-9))
        if scale < 1 {
            tl *= scale
            tr *= scale
            br *= scale
            bl *= scale
        }
        func q(_ v: Float) -> UInt16 { UInt16(min(65535, (v * 256).rounded())) }
        return SIMD4(q(tl), q(tr), q(br), q(bl))
    }
}
