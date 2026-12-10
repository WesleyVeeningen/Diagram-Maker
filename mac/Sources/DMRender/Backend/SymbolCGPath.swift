import CoreGraphics
import Foundation

/// A glyph of `size` px² as a path centred on (0, 0): the outline the marks are drawn with, so a
/// legend swatch is the very shape it stands for. `times` is open (two strokes); stroke it.
public func symbolPath(_ name: SymbolName, size: Double) -> CGPath {
    let path = CGMutablePath()
    let outline = SymbolPaths.segments(name, size: size)
    for segment in outline.segments {
        switch segment {
        case .move(let x, let y): path.move(to: CGPoint(x: x, y: y))
        case .line(let x, let y): path.addLine(to: CGPoint(x: x, y: y))
        case .circle(let r): path.addEllipse(in: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r))
        }
    }
    if outline.closed, case .line = outline.segments.last { path.closeSubpath() }
    return path
}
