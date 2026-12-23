import SwiftUI

/// Small line glyphs for the palette (port of src/ui/analytics/glyphs.tsx), drawn on a 16 pt
/// grid with a 1.25 stroke. Each shows what the item draws: a line across bars, a shaded band,
/// a slope. Drawn in the foreground style.
struct AnalyticsGlyph: View {
    enum Name: Hashable {
        case line, band, distribution, trend, totals
    }

    let name: Name
    var size: CGFloat = 16

    init(_ name: Name, size: CGFloat = 16) {
        self.name = name
        self.size = size
    }

    init(_ key: PaletteItem.Key, size: CGFloat = 16) {
        self.size = size
        switch key {
        case .constant, .average, .percentile, .referenceLine: name = .line
        case .medianQuartiles, .distributionBand: name = .distribution
        case .averageCI, .medianCI, .referenceBand: name = .band
        case .trend: name = .trend
        case .totals: name = .totals
        }
    }

    var body: some View {
        Canvas { context, canvas in
            let scale = canvas.width / 16
            context.scaleBy(x: scale, y: scale)
            let stroke = StrokeStyle(lineWidth: 1.25, lineCap: .round, lineJoin: .round)
            func line(_ points: [CGPoint], opacity: Double = 1) {
                var path = Path()
                path.addLines(points)
                var layer = context
                layer.opacity = opacity
                layer.stroke(path, with: .foreground, style: stroke)
            }
            func fill(_ rect: CGRect, opacity: Double) {
                var layer = context
                layer.opacity = opacity
                layer.fill(Path(roundedRect: rect, cornerRadius: 1), with: .foreground)
            }
            func dot(_ x: CGFloat, _ y: CGFloat) {
                var layer = context
                layer.opacity = 0.55
                layer.fill(
                    Path(ellipseIn: CGRect(x: x - 1, y: y - 1, width: 2, height: 2)),
                    with: .foreground)
            }
            switch name {
            case .line:
                line([CGPoint(x: 3.5, y: 13.5), CGPoint(x: 3.5, y: 7.5)], opacity: 0.45)
                line([CGPoint(x: 8, y: 13.5), CGPoint(x: 8, y: 4.5)], opacity: 0.45)
                line([CGPoint(x: 12.5, y: 13.5), CGPoint(x: 12.5, y: 9.5)], opacity: 0.45)
                line([CGPoint(x: 1.5, y: 7.5), CGPoint(x: 14.5, y: 7.5)])
            case .band:
                fill(CGRect(x: 1.5, y: 5.5, width: 13, height: 5), opacity: 0.18)
                line([CGPoint(x: 1.5, y: 8), CGPoint(x: 14.5, y: 8)])
            case .distribution:
                fill(CGRect(x: 1.5, y: 4, width: 13, height: 8), opacity: 0.12)
                fill(CGRect(x: 1.5, y: 6, width: 13, height: 4), opacity: 0.2)
                line([CGPoint(x: 1.5, y: 4), CGPoint(x: 14.5, y: 4)])
                line([CGPoint(x: 1.5, y: 12), CGPoint(x: 14.5, y: 12)])
            case .trend:
                dot(3.5, 11)
                dot(7, 9.5)
                dot(10, 6)
                dot(12.5, 5.5)
                line([CGPoint(x: 1.5, y: 12.5), CGPoint(x: 14.5, y: 3.5)])
            case .totals:
                line([
                    CGPoint(x: 12, y: 3.5), CGPoint(x: 4, y: 3.5), CGPoint(x: 8.5, y: 8),
                    CGPoint(x: 4, y: 12.5), CGPoint(x: 12, y: 12.5),
                ])
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
