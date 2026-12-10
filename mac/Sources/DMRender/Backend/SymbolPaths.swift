import Foundation

// Glyph outlines for shape marks, centred on (0, 0): the d3-shape symbol types, ported so the
// outline is the web's.

enum SymbolPaths {
    enum Segment: Sendable {
        case move(Double, Double)
        case line(Double, Double)
        case circle(Double)
    }

    /// The outline of a glyph of `size` px² as straight segments (a circle is its own case).
    /// `times` is two open strokes and the rest are closed.
    static func segments(_ name: SymbolName, size: Double) -> (segments: [Segment], closed: Bool) {
        switch name {
        case .circle:
            return ([.circle((size / Double.pi).squareRoot())], true)
        case .cross:
            let r = (size / 5).squareRoot() / 2
            let pts: [(Double, Double)] = [
                (-3 * r, -r), (-r, -r), (-r, -3 * r), (r, -3 * r), (r, -r), (3 * r, -r),
                (3 * r, r), (r, r), (r, 3 * r), (-r, 3 * r), (-r, r), (-3 * r, r),
            ]
            return (polygon(pts), true)
        case .diamond:
            let tan30 = (1.0 / 3).squareRoot()
            let y = (size / (tan30 * 2)).squareRoot()
            let x = y * tan30
            return (polygon([(0, -y), (x, 0), (0, y), (-x, 0)]), true)
        case .square:
            let w = size.squareRoot()
            let x = -w / 2
            return (polygon([(x, x), (x + w, x), (x + w, x + w), (x, x + w)]), true)
        case .star:
            let ka = 0.89081309152928522810
            let kr = sin(Double.pi / 10) / sin(7 * Double.pi / 10)
            let kx = sin(2 * .pi / 10) * kr
            let ky = -cos(2 * .pi / 10) * kr
            let r = (size * ka).squareRoot()
            let x = kx * r
            let y = ky * r
            var pts: [(Double, Double)] = [(0, -r), (x, y)]
            for i in 1..<5 {
                let a = 2 * Double.pi * Double(i) / 5
                let c = cos(a)
                let s = sin(a)
                pts.append((s * r, -c * r))
                pts.append((c * x - s * y, s * x + c * y))
            }
            return (polygon(pts), true)
        case .triangle:
            let sqrt3 = 3.0.squareRoot()
            let y = -(size / (sqrt3 * 3)).squareRoot()
            return (polygon([(0, y * 2), (-sqrt3 * y, -y), (sqrt3 * y, -y)]), true)
        case .wye:
            let c = -0.5
            let s = 3.0.squareRoot() / 2
            let k = 1 / 12.0.squareRoot()
            let a = (k / 2 + 1) * 3
            let r = (size / a).squareRoot()
            let x0 = r / 2
            let y0 = r * k
            let x1 = x0
            let y1 = r * k + r
            let x2 = -x1
            let y2 = y1
            let pts: [(Double, Double)] = [
                (x0, y0), (x1, y1), (x2, y2),
                (c * x0 - s * y0, s * x0 + c * y0), (c * x1 - s * y1, s * x1 + c * y1),
                (c * x2 - s * y2, s * x2 + c * y2),
                (c * x0 + s * y0, c * y0 - s * x0), (c * x1 + s * y1, c * y1 - s * x1),
                (c * x2 + s * y2, c * y2 - s * x2),
            ]
            return (polygon(pts), true)
        case .times:
            let r = (size - min(size / 6, 1.7)).squareRoot() * 0.6189
            return (
                [.move(-r, -r), .line(r, r), .move(-r, r), .line(r, -r)], false
            )
        }
    }

    private static func polygon(_ points: [(Double, Double)]) -> [Segment] {
        points.enumerated().map { i, p in i == 0 ? .move(p.0, p.1) : .line(p.0, p.1) }
    }
}
