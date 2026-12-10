// The chart themes: the design tokens of docs/design.md (src/ui/theme/tokens.ts) as raw colour
// strings, and the fixed theme the goldens and unit tests use.

extension ChartTheme {
    private static let sansStack =
        "-apple-system, BlinkMacSystemFont, \"Inter Variable\", \"Segoe UI\", system-ui, sans-serif"
    private static let monoStack =
        "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Consolas, \"Liberation Mono\", monospace"

    private static let sequentialRamp = [
        "#e7effe", "#c5d8ff", "#a1bdf9", "#7d9fed", "#5981e0", "#3a63cd", "#284cac", "#1c3a8b",
        "#142b67",
    ]
    private static let divergingNegative = ["#b74b21", "#d6673f", "#eb9070", "#f9b9a3", "#fee0d6"]
    private static let divergingPositive = ["#dde8ff", "#b4cbf9", "#89a9f1", "#5981e0", "#325ac2"]

    /// Light: the white chart surface of docs/design.md
    public static let light = ChartTheme(
        mode: .light,
        categorical: [
            "#325ac2", "#0d8f73", "#d79700", "#a43687", "#679725", "#3bacda", "#ba4e25",
            "#aa84d4",
        ],
        other: "#8e8e93", seriesCap: .init(adjacent: 8, allPairs: 3), sequential: sequentialRamp,
        diverging: .init(
            negative: divergingNegative, midpoint: "#e3e3e6", positive: divergingPositive),
        surface: "#ffffff", raised: "#ffffff", ink: "#111113", ink2: "#45454d", ink3: "#6a6a73",
        grid: "#ededef", axis: "#c7c7cc", rule: "rgb(0 0 0 / 0.09)", radius: 7, font: sansStack,
        monoFont: monoStack, fontSize: .init(xs: 11, sm: 12, md: 13))

    /// Dark: the near-black chart surface
    public static let dark = ChartTheme(
        mode: .dark,
        categorical: [
            "#5981e0", "#23aa8a", "#cd9219", "#c35aa4", "#73a434", "#45a8d2", "#cf6139",
            "#ad87d7",
        ],
        other: "#6e6e73", seriesCap: .init(adjacent: 8, allPairs: 3), sequential: sequentialRamp,
        diverging: .init(
            negative: divergingNegative, midpoint: "#2e2e32", positive: divergingPositive),
        surface: "#09090a", raised: "#18181a", ink: "#f5f5f5", ink2: "#b3b3b3", ink3: "#8c8c8c",
        grid: "#18181a", axis: "#34343a", rule: "rgb(255 255 255 / 0.075)", radius: 7,
        font: sansStack, monoFont: monoStack, fontSize: .init(xs: 11, sm: 12, md: 13))

    /// The fixed theme of the scene goldens (src/render/testing.ts): the values only need to be
    /// distinct, not on-brand.
    public static let testing = ChartTheme(
        mode: .light,
        categorical: ["#c01", "#c02", "#c03", "#c04", "#c05", "#c06", "#c07", "#c08"],
        other: "#888", seriesCap: .init(adjacent: 8, allPairs: 3),
        sequential: ["#eef", "#99f", "#00f"],
        diverging: .init(
            negative: ["#f00", "#f88"], midpoint: "#ddd", positive: ["#88f", "#00f"]),
        surface: "#fff", raised: "#fff", ink: "#111", ink2: "#444", ink3: "#666", grid: "#eee",
        axis: "#ccc", rule: "#ddd", radius: 7, font: "sans-serif", monoFont: "monospace",
        fontSize: .init(xs: 11, sm: 12, md: 13))
}
