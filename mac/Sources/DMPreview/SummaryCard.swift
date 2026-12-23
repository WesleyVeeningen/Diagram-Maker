import CoreGraphics

/// The summary card (docs/mac/architecture.md §8.5): what a workbook holds when its view can't be
/// drawn. A title, one line of counts and the reason, a hairline, then the tabs on the left and
/// the data sources with their fields on the right.
///
/// ```
///   Sales by region
///   2 sheets, 1 dashboard, 1 data source
///   Open the workbook to locate orders.csv
///   ──────────────────────────────────────────────
///   SHEETS          DATA SOURCES
///   Sheet 1         Orders
///   Dashboard 1     orders.csv
///                   Dimensions: Region, Category, …
///                   Measures: Sales, Profit, …
/// ```
enum SummaryCard {
    static let width: CGFloat = 600
    static let margin: CGFloat = 32
    static let gutter: CGFloat = 24
    static let leftColumn: CGFloat = 180
    static let maxTabs = 10
    static let maxSources = 3

    static func tiles(_ summary: WorkbookSummary, _ fallback: PreviewFallback) -> (
        CGSize, [Tile]
    ) {
        var tiles: [Tile] = []
        let inner = width - 2 * margin
        var y = margin

        func text(
            _ string: String, _ style: TextStyle, x: CGFloat, width: CGFloat, _ y: inout CGFloat
        ) {
            tiles.append(
                Tile(
                    rect: CGRect(x: x, y: y, width: width, height: style.leading),
                    kind: .text(string, style)))
            y += style.leading
        }

        text(summary.title, .title, x: margin, width: inner, &y)
        y += 2
        text(summary.countsLine, .note, x: margin, width: inner, &y)
        text(fallback.message, .note, x: margin, width: inner, &y)
        y += 16
        tiles.append(Tile(rect: CGRect(x: margin, y: y, width: inner, height: 1), kind: .rule))
        y += 17

        // Left: the tabs in order
        var left = y
        let leftWidth = leftColumn
        text("SHEETS", .section, x: margin, width: leftWidth, &left)
        left += 4
        for name in summary.tabs.prefix(maxTabs) {
            text(name, .body, x: margin, width: leftWidth, &left)
        }
        if summary.tabs.count > maxTabs {
            text("\(summary.tabs.count - maxTabs) more", .note, x: margin, width: leftWidth, &left)
        }
        if summary.tabs.isEmpty { text("None yet", .note, x: margin, width: leftWidth, &left) }

        // Right: each data source, its file and its fields
        var right = y
        let rightX = margin + leftColumn + gutter
        let rightWidth = width - margin - rightX
        text("DATA SOURCES", .section, x: rightX, width: rightWidth, &right)
        right += 4
        for (index, source) in summary.sources.prefix(maxSources).enumerated() {
            if index > 0 { right += 10 }
            text(source.name, .strong, x: rightX, width: rightWidth, &right)
            text(source.detail, .note, x: rightX, width: rightWidth, &right)
            if !source.dimensions.isEmpty {
                text(
                    "Dimensions: " + source.dimensions.joined(separator: ", "), .note,
                    x: rightX, width: rightWidth, &right)
            }
            if !source.measures.isEmpty {
                text(
                    "Measures: " + source.measures.joined(separator: ", "), .note, x: rightX,
                    width: rightWidth, &right)
            }
        }
        if summary.sources.count > maxSources {
            right += 6
            text(
                "\(summary.sources.count - maxSources) more", .note, x: rightX, width: rightWidth,
                &right)
        }
        if summary.sources.isEmpty {
            text("None yet", .note, x: rightX, width: rightWidth, &right)
        }

        let height = max(max(left, right) + margin, 240)
        return (CGSize(width: width, height: height), tiles)
    }
}
