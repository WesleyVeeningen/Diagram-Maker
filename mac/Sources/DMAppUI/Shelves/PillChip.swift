import DMSpec
import SwiftUI

/// A field pill as drawn: outlined when discrete, filled when continuous, "SUM(Sales)" in SF Mono
/// with the aggregation at 75%. The shape tells discrete from continuous, not the colour.
struct PillChip: View {
    let text: PillText
    var isFocused = false

    var body: some View {
        let continuous = text.kind == .continuous
        HStack(spacing: Tokens.space[2]) {
            Image(systemName: text.icon.symbol)
                .font(.system(size: 9, weight: .semibold))
                .frame(width: 12)
                .foregroundStyle(continuous ? Theme.pillContinuousInk : Theme.ink3)
            label(ink: continuous ? Theme.pillContinuousInk : Theme.pillDiscreteInk)
                .font(.code(Tokens.FontSize.sm))
                .lineLimit(1)
                .truncationMode(.tail)
            if text.tableCalc {
                Text("Δ").font(.code(Tokens.FontSize.xs)).foregroundStyle(Theme.ink3)
            }
        }
        .padding(.leading, Tokens.space[3])
        .padding(.trailing, Tokens.space[4])
        .frame(height: Tokens.Layout.pillHeight)
        .frame(maxWidth: 180, alignment: .leading)
        .fixedSize()
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                .fill(continuous ? Theme.pillContinuousBackground : Theme.pillDiscreteBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.pill, style: .continuous)
                .strokeBorder(
                    continuous ? Theme.pillContinuousBorder : Theme.pillDiscreteBorder, lineWidth: 1
                )
        )
        .focusRing(isFocused, radius: Tokens.Radius.pill)
    }

    private func label(ink: Color) -> Text {
        guard let prefix = text.prefix else { return Text(text.name).foregroundStyle(ink) }
        return Text(prefix).foregroundStyle(ink.opacity(0.75))
            + Text("(\(text.name))").foregroundStyle(ink)
    }
}

extension View {
    /// The focus ring: 2 pt in `focusRing`, outside the shape, like the system's
    func focusRing(_ visible: Bool, radius: CGFloat) -> some View {
        overlay {
            if visible {
                RoundedRectangle(cornerRadius: radius + 2, style: .continuous)
                    .strokeBorder(Theme.focusRing, lineWidth: 2)
                    .padding(-3)
                    .allowsHitTesting(false)
            }
        }
    }
}
