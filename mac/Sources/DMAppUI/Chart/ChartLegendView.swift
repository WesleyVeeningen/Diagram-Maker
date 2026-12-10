import DMCore
import DMRender
import SwiftUI

/// The legends beside the chart: colour (categorical slots or a ramp), shape and size, read from
/// the scene. A port of src/ui/marks/Legend.tsx. Pointing at a categorical entry highlights its
/// marks on the chart; leaving the list lets them go.
///
/// The colours are the scene's, already resolved for light or dark, so a legend always matches
/// the marks it explains. Text is ink, never a series colour: the swatch carries the identity.
struct ChartLegendView: View {
    let scene: DMRender.Scene
    /// The marks to highlight, or none
    let onHighlight: ([MarkKey]) -> Void

    var body: some View {
        if !scene.legends.isEmpty {
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: Tokens.space[6]) {
                    ForEach(Array(scene.legends.enumerated()), id: \.offset) { index, legend in
                        LegendCard(legend: legend) { entry in
                            onHighlight(
                                entry.map { scene.markKeys(legend: index, entry: $0) } ?? [])
                        }
                    }
                }
            }
            .scrollIndicators(.automatic)
            .frame(width: Tokens.Layout.legendWidth)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Legends")
        }
    }
}

/// One legend: a caps title with the entry count, then the entries or the ramp
struct LegendCard: View {
    let legend: SceneLegend
    /// An entry pointed at, by index, or nil when the pointer left the list
    let onPoint: (Int?) -> Void

    private var continuous: Bool { legend.kind == .sequential || legend.kind == .diverging }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Tokens.space[3]) {
                CapsLabel(legend.title)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 0)
                if !continuous {
                    Text("\(legend.entries.count)")
                        .font(.ui(Tokens.FontSize.xs))
                        .monospacedDigit()
                        .foregroundStyle(Theme.ink3)
                }
            }
            .padding(.horizontal, Tokens.space[4])
            .frame(height: 30)
            Rectangle().fill(Theme.rule).frame(height: 1)
            if continuous {
                LegendRamp(legend: legend)
                    .padding(Tokens.space[4])
            } else {
                VStack(alignment: .leading, spacing: Tokens.space[1]) {
                    ForEach(Array(legend.entries.enumerated()), id: \.offset) { index, entry in
                        LegendRow(
                            entry: entry, kind: legend.kind,
                            pointable: legend.kind == .categorical && legend.field != nil
                        ) { inside in
                            onPoint(inside ? index : nil)
                        }
                    }
                }
                .padding(.vertical, Tokens.space[3])
                .padding(.horizontal, Tokens.space[2])
            }
        }
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                .fill(Theme.canvas)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
                .strokeBorder(Theme.rule, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(legend.title) legend")
    }
}

/// An entry: its swatch and label. Pointing at it is hover feedback seen tens of times a session,
/// so the row's wash is a plain 150 ms colour ease and the highlight it sets lands on the chart.
struct LegendRow: View {
    let entry: LegendEntry
    let kind: SceneLegend.Kind
    let pointable: Bool
    let onHover: (Bool) -> Void
    @State private var hovered = false

    var body: some View {
        HStack(spacing: Tokens.space[4]) {
            LegendSwatch(entry: entry, kind: kind)
            Text(entry.label)
                .font(.ui(Tokens.FontSize.sm))
                .lineLimit(1)
                .truncationMode(.tail)
                .foregroundStyle(hovered ? Theme.ink1 : Theme.ink2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.space[3])
        .frame(minHeight: 24)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(hovered ? Theme.hover : Color.clear)
        )
        .contentShape(Rectangle())
        .animation(.easeOutToken(Tokens.Duration.fast), value: hovered)
        .onHover { inside in
            guard pointable else { return }
            hovered = inside
            onHover(inside)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The series colour on the mark's own glyph, or the mark at its real area for a size legend
struct LegendSwatch: View {
    let entry: LegendEntry
    let kind: SceneLegend.Kind

    var body: some View {
        if kind == .size {
            // Mark area in px², at its real size up to the 28 pt column
            let side = min(28, (entry.size ?? 64).squareRoot())
            let shape = entry.symbol == .square ? AnyShape(Rectangle()) : AnyShape(Circle())
            shape
                .fill(Theme.selected)
                .overlay(shape.stroke(Theme.ink3, lineWidth: 1))
                .frame(width: side, height: side)
                .frame(width: 28, height: 28)
        } else if let symbol = entry.symbol {
            GlyphShape(symbol: symbol)
                .fill(cssColor(entry.color))
                .frame(width: 10, height: 10)
        } else {
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(cssColor(entry.color))
                .frame(width: 10, height: 10)
        }
    }
}

/// A d3 glyph, scaled to fill its frame
nonisolated struct GlyphShape: SwiftUI.Shape {
    let symbol: SymbolName

    func path(in rect: CGRect) -> Path {
        let outline = symbolPath(symbol, size: 64)
        let box = outline.boundingBoxOfPath
        guard box.width > 0, box.height > 0 else { return Path() }
        let scale = min(rect.width / box.width, rect.height / box.height)
        var transform = CGAffineTransform(translationX: rect.midX, y: rect.midY)
            .scaledBy(x: scale, y: scale)
            .translatedBy(x: -box.midX, y: -box.midY)
        guard let fitted = outline.copy(using: &transform) else { return Path() }
        // The open glyph (times) reads as its stroke
        if symbol == .times {
            return Path(
                fitted.copy(
                    strokingWithWidth: 2, lineCap: .round, lineJoin: .round, miterLimit: 1))
        }
        return Path(fitted)
    }
}

/// Continuous colour: the ramp and the values at its ends (and its middle when it diverges)
struct LegendRamp: View {
    let legend: SceneLegend

    var body: some View {
        let stops = legend.stops ?? legend.entries.map(\.color)
        VStack(alignment: .leading, spacing: Tokens.space[2]) {
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: stops.map(cssColor), startPoint: .leading, endPoint: .trailing)
                )
                .frame(height: 8)
            HStack {
                Text(legend.entries.first?.label ?? "")
                Spacer(minLength: Tokens.space[2])
                if legend.kind == .diverging, legend.entries.count > 2 {
                    Text(legend.entries[1].label)
                    Spacer(minLength: Tokens.space[2])
                }
                Text(legend.entries.last?.label ?? "")
            }
            .font(.ui(Tokens.FontSize.xs))
            .monospacedDigit()
            .foregroundStyle(Theme.ink2)
        }
    }
}

/// A CSS colour string from the scene as a SwiftUI colour
func cssColor(_ css: String) -> Color {
    guard let c = CSSColor(css)?.components else { return .clear }
    return Color(.sRGB, red: c.r, green: c.g, blue: c.b, opacity: c.a)
}
