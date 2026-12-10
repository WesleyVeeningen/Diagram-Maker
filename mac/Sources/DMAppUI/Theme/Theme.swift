import AppKit
import SwiftUI

// The tokens as SwiftUI values. Colours are dynamic: each resolves against the appearance of
// the view drawing it, so the same view is right in light and dark (and in an offscreen
// snapshot window whose appearance a test sets) with no colour scheme plumbing.

extension HexColor {
    var nsColor: NSColor {
        let (red, green, blue) = components
        return NSColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
    }
}

extension NSColor {
    /// A colour that follows the appearance it is drawn in
    static func token(light: HexColor, dark: HexColor) -> NSColor {
        let lightColor = light.nsColor
        let darkColor = dark.nsColor
        return NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? darkColor : lightColor
        }
    }
}

/// `Theme.ink1`, `Theme.accentStrong` and so on: the semantic tokens as SwiftUI colours
@dynamicMemberLookup
public enum Theme {
    public static subscript(dynamicMember key: KeyPath<Palette, HexColor>) -> Color {
        Color(nsColor: .token(light: Tokens.light[keyPath: key], dark: Tokens.dark[keyPath: key]))
    }

    /// A token resolved for an appearance, for AppKit views that draw their own text
    static func color(_ key: KeyPath<Palette, HexColor>, in appearance: NSAppearance) -> NSColor {
        let dark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        return (dark ? Tokens.dark : Tokens.light)[keyPath: key].nsColor
    }

    /// Categorical slot `index` (0-based), never cycled: past the end it is "Other"
    public static func series(_ index: Int) -> Color {
        guard index < Tokens.light.categorical.count else { return Theme.otherSeries }
        return Color(
            nsColor: .token(
                light: Tokens.light.categorical[index], dark: Tokens.dark.categorical[index]))
    }
}

// MARK: Type

extension Font {
    /// The system font at a token size. 13 pt is the body.
    static func ui(_ size: CGFloat = Tokens.FontSize.md, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }

    /// SF Mono, only for things that are code: pill expressions, formulas
    static func code(_ size: CGFloat = Tokens.FontSize.sm, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }
}

/// Section headings in caps: 11 pt semibold, tracked 0.05 em, in `ink3`
struct CapsLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text.uppercased())
            .font(.ui(Tokens.FontSize.xs, weight: .semibold))
            .tracking(Tokens.FontSize.xs * Tokens.trackingCaps)
            .foregroundStyle(Theme.ink3)
    }
}

// MARK: Motion

extension Animation {
    /// `--ease-out` for anything entering or responding
    static func easeOutToken(_ duration: Double = Tokens.Duration.fast) -> Animation {
        let p = Tokens.Easing.easeOut
        return .timingCurve(p[0], p[1], p[2], p[3], duration: duration)
    }

    /// `--ease-in-out` for things moving on screen, like a pane collapsing
    static func easeInOutToken(_ duration: Double = Tokens.Duration.slow) -> Animation {
        let p = Tokens.Easing.easeInOut
        return .timingCurve(p[0], p[1], p[2], p[3], duration: duration)
    }
}

/// Run a model change with no animation at all: keyboard-driven actions never animate
@MainActor func withoutAnimation<Result>(_ body: () throws -> Result) rethrows -> Result {
    var transaction = Transaction(animation: nil)
    transaction.disablesAnimations = true
    return try withTransaction(transaction, body)
}
