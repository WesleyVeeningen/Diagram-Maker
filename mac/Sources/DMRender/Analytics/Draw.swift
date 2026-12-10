import DMCore
import DMSpec
import Foundation

// Draws computed analytics onto a built scene (port of src/render/analytics/draw.ts): shaded
// regions go under the marks, lines and labels over them, and each item becomes a hoverable
// annotation with its tooltip. Pure: a new scene comes back, the one passed in is left alone.
//
// The web clips a trend line to its pane with an SVG group. The scene's shapes have no clip of
// their own, so the line, its band and the band's edges are clipped to the pane here.

/// Pointer reach of a line, in px
public let annotationLineReach = 5.0
/// Samples along a curved trend line
private let samples = 96
private let day = 86_400_000.0

/// What the pointer can find on an analytics item
public enum AnnotationHit: Hashable, Sendable {
    case rect(Rect)
    /// Points along a line
    case polyline([Point])
}

public struct TrendStats: Hashable, Sendable {
    public var rSquared: Double
    public var pValue: Double
    public var coefficients: [Double]
    public var n: Int
}

/// One hoverable analytics item in one pane
public struct SceneAnnotation: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case referenceLine, referenceBand, distributionBand, trendLine
    }

    public var item: Id
    public var kind: Kind
    public var pane: Int
    public var hit: AnnotationHit
    public var color: String
    public var tooltip: Tooltip
    public var values: [Double]
    public var stats: TrendStats?
}

/// A scene with the analytics drawn into it, and what the pointer can find on them
public struct AnnotatedScene: Sendable {
    public var scene: Scene
    public var annotations: [SceneAnnotation]
}

private func toPx(_ scale: PaneScale, _ value: Double) -> Double {
    let (d0, d1) = (scale.domain[0], scale.domain[1])
    let (r0, r1) = (scale.range[0], scale.range[1])
    if d1 == d0 { return (r0 + r1) / 2 }
    return r0 + (value - d0) / (d1 - d0) * (r1 - r0)
}

private func fromPx(_ scale: PaneScale, _ px: Double) -> Double {
    let (d0, d1) = (scale.domain[0], scale.domain[1])
    let (r0, r1) = (scale.range[0], scale.range[1])
    return d0 + (px - r0) / (r1 - r0) * (d1 - d0)
}

private func crisp(_ value: Double) -> Double { value.rounded() + 0.5 }

/// The scene with every computed analytics group drawn into it
public func drawAnalytics(_ scene: Scene, _ result: AnalyticsResult, theme: ChartTheme)
    -> AnnotatedScene
{
    if result.groups.isEmpty { return AnnotatedScene(scene: scene, annotations: []) }
    var under: [Shape] = []
    var over: [Shape] = []
    var annotations: [SceneAnnotation] = []
    let labelFont = FontSpec(size: theme.fontSize.xs, weight: 500, family: .sans)
    // Shades of ink read on both themes; marks keep their own colours
    let lineColor = theme.ink2
    let bandColor = theme.ink

    /// Extent of some marks across a pane, for Cell scope
    func cellExtent(_ rows: [Int], pane: Int, alongX: Bool) -> (Double, Double)? {
        let set = Set(rows.map { UInt32($0) })
        var low = Double.infinity
        var high = -Double.infinity
        for batch in scene.marks where batch.pane == pane {
            for i in 0..<batch.count where set.contains(batch.row[i]) {
                let b = batch.bounds(at: i)
                let (a, size) = alongX ? (b.x, b.width) : (b.y, b.height)
                low = min(low, a)
                high = max(high, a + size)
            }
        }
        if !(high > low) { return nil }
        let pad = high - low < 12 ? 6.0 : 2.0
        return (low - pad, high + pad)
    }

    func drawReference(_ group: ReferenceGroup) {
        let kind = SceneAnnotation.Kind(rawValue: group.kind.rawValue) ?? .referenceLine
        for paneIndex in group.panes {
            guard paneIndex < scene.panes.count else { continue }
            let pane = scene.panes[paneIndex]
            let horizontal = group.axis.orientation == .y
            guard let scale = horizontal ? pane.y : pane.x else { continue }
            let rect = pane.rect
            // The span across the pane: the whole pane, or the cell's marks
            let span: (Double, Double)?
            if let cell = group.cell {
                span = cellExtent(cell, pane: paneIndex, alongX: horizontal)
            } else {
                span = horizontal ? (rect.x, rect.maxX) : (rect.y, rect.maxY)
            }
            guard let (s0, s1) = span else { continue }
            func inside(_ px: Double) -> Bool {
                horizontal
                    ? px >= rect.y - 0.5 && px <= rect.maxY + 0.5
                    : px >= rect.x - 0.5 && px <= rect.maxX + 0.5
            }

            for fill in group.fills {
                let a = toPx(scale, fill.from)
                let b = toPx(scale, fill.to)
                let low = max(min(a, b), horizontal ? rect.y : rect.x)
                let high = min(max(a, b), horizontal ? rect.maxY : rect.maxX)
                if !(high > low) { continue }
                let shaded =
                    horizontal
                    ? Rect(x: s0, y: low, width: s1 - s0, height: high - low)
                    : Rect(x: low, y: s0, width: high - low, height: s1 - s0)
                under.append(
                    .rect(
                        RectShape(rect: shaded, fill: bandColor, opacity: 0.05 + 0.09 * fill.shade))
                )
                if kind == .referenceBand {
                    annotations.append(
                        SceneAnnotation(
                            item: group.item, kind: kind, pane: paneIndex, hit: .rect(shaded),
                            color: bandColor, tooltip: group.tooltip, values: group.values))
                }
            }

            // Lines. A band draws none of its own: its edge only carries the label.
            let drawsLines = kind != .referenceBand
            for (index, line) in group.lines.enumerated() {
                let at = toPx(scale, line.value)
                if !at.isFinite || !inside(at) { continue }
                if drawsLines {
                    over.append(
                        .line(
                            horizontal
                                ? LineShape(
                                    x1: s0, y1: crisp(at), x2: s1, y2: crisp(at), stroke: lineColor,
                                    strokeWidth: 1.5)
                                : LineShape(
                                    x1: crisp(at), y1: s0, x2: crisp(at), y2: s1, stroke: lineColor,
                                    strokeWidth: 1.5)))
                    // The main line of a line item answers hover; each cut of a distribution too
                    if kind == .distributionBand || index == 0 {
                        annotations.append(
                            SceneAnnotation(
                                item: group.item, kind: kind, pane: paneIndex,
                                hit: .polyline(
                                    horizontal
                                        ? [Point(x: s0, y: at), Point(x: s1, y: at)]
                                        : [Point(x: at, y: s0), Point(x: at, y: s1)]),
                                color: lineColor, tooltip: group.tooltip, values: group.values))
                    }
                }
                // One label per line, in the first pane it is drawn in for Table scope
                guard let text = line.text, !text.isEmpty, paneIndex == group.panes.first else {
                    continue
                }
                over.append(
                    .text(
                        horizontal
                            ? TextShape(
                                x: s1 - 4, y: at - 3, text: text, font: labelFont, fill: theme.ink,
                                align: .right, baseline: .bottom)
                            : TextShape(
                                x: at + 4, y: s0 + 4, text: text, font: labelFont, fill: theme.ink,
                                align: .left, baseline: .top)))
            }
        }
    }

    func drawTrend(_ group: TrendGroup) {
        guard group.pane < scene.panes.count else { return }
        let pane = scene.panes[group.pane]
        guard let x = pane.x, let y = pane.y else { return }
        // A line per colour takes that colour; one line for every mark is ink
        var color = lineColor
        if group.perColor {
            let rows = Set(group.marks.map { UInt32($0) })
            search: for batch in scene.marks where batch.pane == group.pane {
                for i in 0..<batch.count where rows.contains(batch.row[i]) {
                    color = scene.palette[Int(batch.color[i])]
                    break search
                }
            }
        }
        let count = group.fit.model.type == .linear ? 2 : samples
        let (px0, px1) = (x.range[0], x.range[1])
        var points: [Point] = []
        var upper: [Point] = []
        var lower: [Point] = []
        for i in 0..<count {
            let px = px0 + (px1 - px0) * Double(i) / Double(count - 1)
            let raw = fromPx(x, px)
            let value = group.time ? raw / day : raw
            let predicted = group.fit.predict(value)
            if !predicted.isFinite { continue }
            points.append(Point(x: px, y: toPx(y, predicted)))
            if group.confidenceBands, let (low, high) = group.fit.interval(value, level: 0.95) {
                upper.append(Point(x: px, y: toPx(y, high)))
                lower.append(Point(x: px, y: toPx(y, low)))
            }
        }
        if points.count < 2 { return }
        let clip = pane.rect
        if upper.count >= 2 {
            let band = clipPolygon(upper + lower.reversed(), to: clip)
            if band.count >= 3 {
                over.append(.path(PathShape(points: band, closed: true, fill: color, opacity: 0.1)))
            }
            for edge in clipPolyline(upper, to: clip) + clipPolyline(lower, to: clip) {
                over.append(.path(PathShape(points: edge, stroke: color, strokeWidth: 1)))
            }
        }
        // Hovered only where it is drawn: each piece inside the pane is a hit path of its own
        for piece in clipPolyline(points, to: clip) {
            over.append(.path(PathShape(points: piece, stroke: color, strokeWidth: 2)))
            annotations.append(
                SceneAnnotation(
                    item: group.item, kind: .trendLine, pane: group.pane, hit: .polyline(piece),
                    color: color, tooltip: group.tooltip, values: group.fit.coefficients,
                    stats: TrendStats(
                        rSquared: group.fit.rSquared, pValue: group.fit.pValue,
                        coefficients: group.fit.coefficients, n: group.fit.n)))
        }
    }

    for group in result.groups {
        switch group {
        case .reference(let reference): drawReference(reference)
        case .trend(let trend): drawTrend(trend)
        }
    }

    var drawn = scene
    drawn.under += under
    drawn.over += over
    return AnnotatedScene(scene: drawn, annotations: annotations)
}

/// The annotation under the pointer: the nearest line within reach, else a band under it. Lines
/// win over bands, so a line on a band stays reachable.
public func hitAnnotation(_ annotations: [SceneAnnotation], x: Double, y: Double)
    -> SceneAnnotation?
{
    var best: SceneAnnotation?
    var bestDistance = annotationLineReach
    var band: SceneAnnotation?
    for annotation in annotations {
        switch annotation.hit {
        case .rect(let rect):
            if rect.contains(x: x, y: y) { band = annotation }
        case .polyline(let points):
            for i in points.indices.dropLast() {
                let distance = segmentDistance(x, y, points[i], points[i + 1])
                if distance <= bestDistance {
                    bestDistance = distance
                    best = annotation
                }
            }
        }
    }
    return best ?? band
}

private func segmentDistance(_ x: Double, _ y: Double, _ a: Point, _ b: Point) -> Double {
    let dx = b.x - a.x
    let dy = b.y - a.y
    let length = dx * dx + dy * dy
    let t = length == 0 ? 0 : max(0, min(1, ((x - a.x) * dx + (y - a.y) * dy) / length))
    return hypot(x - (a.x + t * dx), y - (a.y + t * dy))
}

// MARK: Clipping to a pane

/// The parts of a polyline inside `rect` (Liang–Barsky per segment). A line that leaves and
/// comes back is several pieces.
func clipPolyline(_ points: [Point], to rect: Rect) -> [[Point]] {
    var pieces: [[Point]] = []
    var current: [Point] = []
    for i in points.indices.dropLast() {
        guard let (a, b) = clipSegment(points[i], points[i + 1], to: rect) else {
            if current.count >= 2 { pieces.append(current) }
            current = []
            continue
        }
        if let last = current.last, last == a {
            current.append(b)
        } else {
            if current.count >= 2 { pieces.append(current) }
            current = [a, b]
        }
        // The segment was cut at its end: the next one starts a new piece
        if b != points[i + 1] {
            pieces.append(current)
            current = []
        }
    }
    if current.count >= 2 { pieces.append(current) }
    return pieces
}

private func clipSegment(_ a: Point, _ b: Point, to rect: Rect) -> (Point, Point)? {
    let dx = b.x - a.x
    let dy = b.y - a.y
    var t0 = 0.0
    var t1 = 1.0
    for (p, q) in [
        (-dx, a.x - rect.x), (dx, rect.maxX - a.x), (-dy, a.y - rect.y), (dy, rect.maxY - a.y),
    ] {
        if p == 0 {
            if q < 0 { return nil }
            continue
        }
        let r = q / p
        if p < 0 {
            if r > t1 { return nil }
            t0 = max(t0, r)
        } else {
            if r < t0 { return nil }
            t1 = min(t1, r)
        }
    }
    let start = t0 == 0 ? a : Point(x: a.x + t0 * dx, y: a.y + t0 * dy)
    let end = t1 == 1 ? b : Point(x: a.x + t1 * dx, y: a.y + t1 * dy)
    return (start, end)
}

/// A polygon cut to `rect` (Sutherland–Hodgman, one edge of the rectangle at a time)
func clipPolygon(_ polygon: [Point], to rect: Rect) -> [Point] {
    typealias Edge = (inside: (Point) -> Bool, cross: (Point, Point) -> Point)
    func atX(_ x: Double) -> (Point, Point) -> Point {
        { a, b in Point(x: x, y: a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x)) }
    }
    func atY(_ y: Double) -> (Point, Point) -> Point {
        { a, b in Point(x: a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y), y: y) }
    }
    let edges: [Edge] = [
        ({ $0.x >= rect.x }, atX(rect.x)), ({ $0.x <= rect.maxX }, atX(rect.maxX)),
        ({ $0.y >= rect.y }, atY(rect.y)), ({ $0.y <= rect.maxY }, atY(rect.maxY)),
    ]
    var output = polygon
    for edge in edges {
        let input = output
        output = []
        guard let last = input.last else { break }
        var previous = last
        for point in input {
            if edge.inside(point) {
                if !edge.inside(previous) { output.append(edge.cross(previous, point)) }
                output.append(point)
            } else if edge.inside(previous) {
                output.append(edge.cross(previous, point))
            }
            previous = point
        }
    }
    return output
}
