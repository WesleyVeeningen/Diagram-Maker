import CoreGraphics

// The design tokens of docs/design.md, as Swift constants (port of src/ui/theme/tokens.ts and
// the semantic layer of tokens.css). `swift build` can't compile an asset catalog, so colours
// live here as hex values, written out per theme like the web file. TokensTests compares them
// with fixtures/golden/model/tokens.json, which the web side writes, so the two can't drift.

/// A colour as the web writes it: `#rrggbb`, with an optional alpha for the washes and rules
/// (`rgb(0 0 0 / 0.09)` on the web).
public struct HexColor: Hashable, Sendable, CustomStringConvertible {
    public let hex: String
    public let alpha: Double

    public init(_ hex: String, alpha: Double = 1) {
        precondition(hex.count == 7 && hex.first == "#", "Expected #rrggbb, got \(hex)")
        self.hex = hex.lowercased()
        self.alpha = alpha
    }

    /// Red, green and blue from 0 to 1
    public var components: (red: Double, green: Double, blue: Double) {
        let value = Int(hex.dropFirst(), radix: 16) ?? 0
        return (
            Double((value >> 16) & 0xff) / 255, Double((value >> 8) & 0xff) / 255,
            Double(value & 0xff) / 255
        )
    }

    public var description: String { alpha == 1 ? hex : "\(hex) @ \(alpha)" }
}

/// One theme's semantic colours (the `--surface-*`, `--ink-*`, `--accent-*` and `--pill-*`
/// custom properties)
public struct Palette: Hashable, Sendable {
    /// Bars: toolbar strip, sheet tabs, status bar
    public var app: HexColor
    /// Panels, shelves, cards
    public var panel: HexColor
    /// Sheet and chart surface
    public var canvas: HexColor
    /// Inputs, empty shelf wells
    public var sunken: HexColor
    /// Menus, tooltips
    public var raised: HexColor
    public var hover: HexColor
    public var selected: HexColor
    public var ink1: HexColor
    public var ink2: HexColor
    public var ink3: HexColor
    /// Region hairlines
    public var rule: HexColor
    /// Control borders
    public var ruleStrong: HexColor
    /// Fills: the one primary button, the drop halo. Always with `accentOn` text.
    public var accent: HexColor
    public var accentOn: HexColor
    /// Lines, icons and text drawn in the accent: focus ring, insertion line, active tab
    public var accentStrong: HexColor
    public var accentWash: HexColor
    public var accentInk: HexColor
    public var focusRing: HexColor
    public var pillDiscreteBackground: HexColor
    public var pillDiscreteBorder: HexColor
    public var pillDiscreteInk: HexColor
    public var pillContinuousBackground: HexColor
    public var pillContinuousBorder: HexColor
    public var pillContinuousInk: HexColor
    public var chartGrid: HexColor
    public var chartAxis: HexColor
    public var statusGood: HexColor
    public var statusWarning: HexColor
    public var statusSerious: HexColor
    public var statusCritical: HexColor
    /// The categorical palette in its fixed order. Never reorder it, never cycle it.
    public var categorical: [HexColor]
    public var otherSeries: HexColor
}

public enum Tokens {
    // MARK: Primitives

    /// Ultraviolet, OKLCH hue 292
    public static let violet: [Int: HexColor] = [
        50: HexColor("#f3f0ff"), 300: HexColor("#bfafff"), 400: HexColor("#ae96ff"),
        500: HexColor("#9d7cff"), 600: HexColor("#733bde"), 700: HexColor("#5623ae"),
    ]

    /// Cobalt, 100 (light) to 900 (dark)
    public static let sequential: [HexColor] = [
        "#e7effe", "#c5d8ff", "#a1bdf9", "#7d9fed", "#5981e0", "#3a63cd", "#284cac", "#1c3a8b",
        "#142b67",
    ].map { HexColor($0) }

    public static let categoricalNames = [
        "cobalt", "viridian", "ochre", "plum", "moss", "cerulean", "rust", "heather",
    ]

    // MARK: Themes

    public static let light = Palette(
        app: HexColor("#fafafb"), panel: HexColor("#f6f6f8"), canvas: HexColor("#ffffff"),
        sunken: HexColor("#efeff1"), raised: HexColor("#ffffff"),
        hover: HexColor("#000000", alpha: 0.043), selected: HexColor("#000000", alpha: 0.07),
        ink1: HexColor("#111113"), ink2: HexColor("#45454d"), ink3: HexColor("#6a6a73"),
        rule: HexColor("#000000", alpha: 0.09), ruleStrong: HexColor("#000000", alpha: 0.16),
        accent: violet[500]!, accentOn: HexColor("#000000"), accentStrong: violet[600]!,
        accentWash: violet[50]!, accentInk: violet[700]!, focusRing: violet[600]!,
        pillDiscreteBackground: HexColor("#ffffff"), pillDiscreteBorder: HexColor("#6a6a73"),
        pillDiscreteInk: HexColor("#111113"), pillContinuousBackground: sequential[0],
        pillContinuousBorder: sequential[5], pillContinuousInk: sequential[7],
        chartGrid: HexColor("#ededef"), chartAxis: HexColor("#c7c7cc"),
        statusGood: HexColor("#0e7a4a"), statusWarning: HexColor("#8a6000"),
        statusSerious: HexColor("#b4530a"), statusCritical: HexColor("#c9202c"),
        categorical: [
            "#325ac2", "#0d8f73", "#d79700", "#a43687", "#679725", "#3bacda", "#ba4e25", "#aa84d4",
        ].map { HexColor($0) },
        otherSeries: HexColor("#8e8e93"))

    public static let dark = Palette(
        app: HexColor("#0b0b0d"), panel: HexColor("#0e0e0f"), canvas: HexColor("#09090a"),
        sunken: HexColor("#151517"), raised: HexColor("#18181a"),
        hover: HexColor("#ffffff", alpha: 0.05), selected: HexColor("#ffffff", alpha: 0.09),
        ink1: HexColor("#f5f5f5"), ink2: HexColor("#b3b3b3"), ink3: HexColor("#8c8c8c"),
        rule: HexColor("#ffffff", alpha: 0.075), ruleStrong: HexColor("#ffffff", alpha: 0.14),
        accent: violet[500]!, accentOn: HexColor("#000000"), accentStrong: violet[400]!,
        accentWash: HexColor("#9d7cff", alpha: 0.18), accentInk: violet[300]!,
        focusRing: violet[400]!,
        pillDiscreteBackground: HexColor("#09090a"), pillDiscreteBorder: HexColor("#8c8c8c"),
        pillDiscreteInk: HexColor("#f5f5f5"), pillContinuousBackground: HexColor("#1a2a52"),
        pillContinuousBorder: sequential[4], pillContinuousInk: sequential[1],
        chartGrid: HexColor("#18181a"), chartAxis: HexColor("#34343a"),
        statusGood: HexColor("#30d158"), statusWarning: HexColor("#ffd60a"),
        statusSerious: HexColor("#ff9f33"), statusCritical: HexColor("#ff6b66"),
        categorical: [
            "#5981e0", "#23aa8a", "#cd9219", "#c35aa4", "#73a434", "#45a8d2", "#cf6139", "#ad87d7",
        ].map { HexColor($0) },
        otherSeries: HexColor("#6e6e73"))

    // MARK: Type, space, shape

    /// Point sizes. 13 is the UI body on purpose: this is a dense tool.
    public enum FontSize {
        public static let xs: CGFloat = 11
        public static let sm: CGFloat = 12
        public static let md: CGFloat = 13
        public static let lg: CGFloat = 15
        public static let xl: CGFloat = 18
        public static let xxl: CGFloat = 22
    }

    /// Letter spacing of the caps section labels, as a fraction of the size
    public static let trackingCaps: CGFloat = 0.05

    /// The 4 pt grid: `space[1]` is 2, `space[4]` is 8 and so on
    public static let space: [CGFloat] = [0, 2, 4, 6, 8, 12, 16, 24, 32, 48]

    public enum Radius {
        public static let pill: CGFloat = 6
        public static let control: CGFloat = 7
        public static let panel: CGFloat = 9
        public static let window: CGFloat = 13
    }

    /// The shell grid from design.md. The top bar is the window toolbar on the Mac.
    public enum Layout {
        public static let dataPaneWidth: CGFloat = 236
        public static let cardsWidth: CGFloat = 196
        public static let legendWidth: CGFloat = 188
        public static let shelfHeight: CGFloat = 34
        public static let pillHeight: CGFloat = 22
        public static let tabBarHeight: CGFloat = 36
        public static let statusBarHeight: CGFloat = 28
    }

    // MARK: Motion

    /// Durations in seconds. Nothing in the UI runs longer than 0.3.
    public enum Duration {
        public static let fast = 0.150
        public static let base = 0.200
        public static let slow = 0.240
    }

    /// Cubic Bézier control points (x1, y1, x2, y2)
    public enum Easing {
        public static let easeOut = [0.165, 0.84, 0.44, 1]
        public static let easeOutStrong = [0.19, 1, 0.22, 1]
        public static let easeInOut = [0.77, 0, 0.175, 1]
    }

    /// The pill settle spring: critically damped, response about 0.3 s (architecture §9)
    public static let settleResponse = 0.3
}
