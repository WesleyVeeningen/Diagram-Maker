import DMShowMe
import SwiftUI

// Small stroke glyphs for mark types and Show Me charts on a 16 pt grid (port of
// src/ui/marks/glyphs.tsx). Our own drawings: plain shapes, nothing taken from another product.
// The web keeps them as SVG, so they are kept here as the same path text and parsed once.

/// One drawing: SVG path data (`M`, `L`, `H`, `V`, `Z` and their relative forms), rectangles
/// and circles, on a 16 × 16 grid
struct GlyphDrawing: Sendable {
    var paths: [String] = []
    var rects: [(x: Double, y: Double, width: Double, height: Double, radius: Double)] = []
    var circles: [(x: Double, y: Double, r: Double)] = []

    /// The outline at `size`, stroked by the caller
    func path(size: CGFloat) -> Path {
        let scale = size / 16
        var result = Path()
        for data in paths { result.addPath(svgPath(data)) }
        for rect in rects {
            result.addRoundedRect(
                in: CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height),
                cornerSize: CGSize(width: rect.radius, height: rect.radius))
        }
        for circle in circles {
            result.addEllipse(
                in: CGRect(
                    x: circle.x - circle.r, y: circle.y - circle.r, width: circle.r * 2,
                    height: circle.r * 2))
        }
        return result.applying(CGAffineTransform(scaleX: scale, y: scale))
    }
}

/// The subset of SVG path syntax the glyphs use. Numbers may run together (`2.5-1`, `.5.5`) the
/// way SVG allows, and a command repeats for extra coordinates.
func svgPath(_ data: String) -> Path {
    var path = Path()
    var tokens: [String] = []
    var number = ""
    func flush() {
        if !number.isEmpty { tokens.append(number) }
        number = ""
    }
    for character in data {
        if character.isLetter {
            flush()
            tokens.append(String(character))
        } else if character == "-" {
            flush()
            number = "-"
        } else if character == "." && number.contains(".") {
            flush()
            number = "."
        } else if character.isNumber || character == "." {
            number.append(character)
        } else {
            flush()
        }
    }
    flush()

    var index = 0
    var command: Character = "M"
    var current = CGPoint.zero
    var start = CGPoint.zero
    func next() -> Double {
        defer { index += 1 }
        return index < tokens.count ? Double(tokens[index]) ?? 0 : 0
    }
    while index < tokens.count {
        if let letter = tokens[index].first, letter.isLetter {
            command = letter
            index += 1
            if letter == "Z" || letter == "z" {
                path.closeSubpath()
                current = start
                continue
            }
        }
        let relative = command.isLowercase
        switch command.uppercased() {
        case "M":
            let point = CGPoint(x: next(), y: next())
            current = relative ? CGPoint(x: current.x + point.x, y: current.y + point.y) : point
            start = current
            path.move(to: current)
            // Further pairs after a move are lines
            command = relative ? "l" : "L"
        case "L":
            let point = CGPoint(x: next(), y: next())
            current = relative ? CGPoint(x: current.x + point.x, y: current.y + point.y) : point
            path.addLine(to: current)
        case "H":
            let x = next()
            current.x = relative ? current.x + x : x
            path.addLine(to: current)
        case "V":
            let y = next()
            current.y = relative ? current.y + y : y
            path.addLine(to: current)
        default:
            index += 1
        }
    }
    return path
}

/// A glyph drawn like an icon: 1.8 pt round strokes on the 16 pt grid, in the current colour
struct Glyph: View {
    let drawing: GlyphDrawing
    var size: CGFloat = 16

    var body: some View {
        drawing.path(size: size)
            .stroke(
                style: StrokeStyle(
                    lineWidth: 1.8 * size / 16, lineCap: .round, lineJoin: .round)
            )
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

private let barGlyph = GlyphDrawing(paths: ["M2.5 3.5h7M2.5 8h11M2.5 12.5h5"])
private let lineGlyph = GlyphDrawing(paths: ["M2 12 6 7l3 2.5L14 4"])
private let areaGlyph = GlyphDrawing(paths: ["M2 13.5V10l4-4 3 2.5L14 4v9.5z"])
private let mapGlyph = GlyphDrawing(paths: [
    "M2 4 6 2.5l4 1.5 4-1.5v9.5L10 13.5 6 12l-4 1.5zM6 2.5V12M10 4v9.5"
])
private let pieGlyph = GlyphDrawing(paths: ["M8 2.5V8l4.75 2.75"], circles: [(8, 8, 5.5)])
private let ganttGlyph = GlyphDrawing(paths: ["M2.5 4h5M5.5 8h7M4 12h5"])

extension ResolvedMarkType {
    var glyph: GlyphDrawing {
        switch self {
        case .bar: barGlyph
        case .line: lineGlyph
        case .area: areaGlyph
        case .square:
            GlyphDrawing(rects: [(2.5, 2.5, 4.5, 4.5, 0.75), (9, 9, 4.5, 4.5, 0.75)])
        case .circle: GlyphDrawing(circles: [(5, 10.5, 2.25), (11, 5, 2.75)])
        case .shape:
            GlyphDrawing(
                paths: ["m4.5 2.5 2.5 4.25h-5z", "M9.5 9.5h4v4h-4z"], circles: [(5, 11.5, 2)])
        case .text: GlyphDrawing(paths: ["M3 3.5h10M8 3.5v9.5"])
        case .map: mapGlyph
        case .pie: pieGlyph
        case .gantt: ganttGlyph
        case .polygon: GlyphDrawing(paths: ["m3 11 2-7 7 1.5 1.5 6.5-6 1z"])
        }
    }
}

extension ChartId {
    var glyph: GlyphDrawing {
        switch self {
        case .textTable: GlyphDrawing(paths: ["M2.5 4h11M2.5 8h11M2.5 12h11M6 2.5v11"])
        case .heatMap:
            GlyphDrawing(rects: [
                (2.5, 2.5, 4.5, 4.5, 0.5), (9, 2.5, 4.5, 4.5, 0.5), (2.5, 9, 4.5, 4.5, 0.5),
                (9, 9, 4.5, 4.5, 0.5),
            ])
        case .highlightTable:
            GlyphDrawing(paths: [
                "M2.5 2.5h11v11h-11zM2.5 8h11M8 2.5v11", "M3.75 4h2.75M3.75 5.5h2",
            ])
        case .symbolMap:
            GlyphDrawing(
                paths: ["M2 4 6 2.5l4 1.5 4-1.5v9.5L10 13.5 6 12l-4 1.5z"], circles: [(8, 7.5, 1.5)]
            )
        case .filledMap: mapGlyph
        case .pie: pieGlyph
        case .horizontalBars: barGlyph
        case .stackedBars:
            GlyphDrawing(paths: ["M2.5 3.5h4M6.5 3.5h4M2.5 8h6M8.5 8h5M2.5 12.5h3M5.5 12.5h3"])
        case .sideBySideBars:
            GlyphDrawing(paths: ["M3.5 13.5v-5M5.5 13.5v-9M9.5 13.5v-7M11.5 13.5v-4M2 13.5h12"])
        case .treemap: GlyphDrawing(paths: ["M2.5 2.5h11v11h-11zM9 2.5v11M2.5 9H9M9 7h4.5"])
        case .circleView: GlyphDrawing(circles: [(4.5, 4.5, 1.5), (4.5, 11, 1.5), (11, 7, 1.5)])
        case .sideBySideCircles:
            GlyphDrawing(paths: ["M2 13.5h12"], circles: [(4, 10, 1.5), (8, 5, 1.5), (12, 8, 1.5)])
        case .continuousLines: lineGlyph
        case .discreteLines: GlyphDrawing(paths: ["M2 11 5 7l2 3 2-4 2 3 3-5M2 13.5h12"])
        case .dualLines: GlyphDrawing(paths: ["M2 11 6 6l3 2 5-4M2 13 6 10l3 1 5-3"])
        case .continuousArea: areaGlyph
        case .discreteArea: GlyphDrawing(paths: ["M2 13.5V9l3-3 3 2 3-4 3 3v6.5z"])
        case .dualCombination:
            GlyphDrawing(paths: ["M3.5 13.5v-4M7 13.5v-6M10.5 13.5v-3M2 9l4.5-4 3.5 2.5L14 4"])
        case .scatterPlot:
            GlyphDrawing(
                paths: ["M2.5 2.5v11h11"], circles: [(6, 9.5, 1), (9, 6.5, 1), (11.5, 4.5, 1)])
        case .histogram: GlyphDrawing(paths: ["M2.5 13.5V9h2.75V5H8v3h2.75v3h2.75v2.5z"])
        case .boxAndWhisker:
            GlyphDrawing(paths: ["M8 2.5v3M8 11v2.5M5 5.5h6V11H5zM5 8h6M6.5 2.5h3M6.5 13.5h3"])
        case .gantt: ganttGlyph
        case .bulletGraph: GlyphDrawing(paths: ["M2.5 6h11v4h-11zM2.5 8h7M11 4.5v7"])
        case .packedBubbles:
            GlyphDrawing(circles: [(6, 9, 3.5), (11.25, 5.75, 2.25), (11.5, 11.25, 1.5)])
        }
    }
}
