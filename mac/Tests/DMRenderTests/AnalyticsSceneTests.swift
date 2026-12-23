import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

/// The analytics drawn over a chart (#109), one snapshot per item type in light and dark: a
/// golden sheet with items added goes through prepareAnalytics → buildScene → drawAnalytics,
/// the path the session takes. The numbers behind them are checked in AnalyticsNumericTests
/// and the end-to-end tests; these are about where and how they are drawn.
@Suite struct AnalyticsSceneTests {
    enum Mode: String, CaseIterable {
        case light, dark

        var theme: ChartTheme { self == .light ? .light : .dark }
    }

    static func items(_ json: [String]) throws -> [AnalyticsItem] {
        try json.map { try AnalyticsItem(json: JSONParser.parse($0), path: JSONPath()) }
    }

    /// The golden `name` with these items (and totals, aggregated from the marks: the goldens
    /// have no totals query to run), drawn at 640 × 400
    static func draw(
        _ name: String, _ items: [String], totals: Totals? = nil, mode: Mode
    ) throws -> AnnotatedScene {
        let analytics = try Self.items(items)
        let compiled = try #require(
            try CompiledInput.compiled(named: name) { sheet in
                sheet.analytics = analytics
                if let totals { sheet.totals = totals }
            })
        let prepared = prepareAnalytics(
            sheet: compiled.sheet, input: compiled.input, compiled: compiled.view,
            totalRows: nil, parameters: [])
        #expect(prepared.analytics.warnings.isEmpty, "\(prepared.analytics.warnings)")
        let options = BuildOptions(
            theme: mode.theme, size: Size(width: 640, height: 400), measureText: coreTextMeasure)
        return drawAnalytics(
            buildScene(
                layout: prepared.input.layout, rows: prepared.input.rows,
                encoding: prepared.input.encoding, options: options),
            prepared.analytics, theme: mode.theme)
    }

    static func measure(_ computation: String, _ field: String = "sales") -> String {
        """
        {"source": "measure", "field": "\(field)", "aggregation": "sum", "computation": "\(computation)"}
        """
    }

    // MARK: example-ex1-sheet1: SUM(Sales) by Category, as bars

    @Test(arguments: Mode.allCases)
    func `reference lines`(mode: Mode) throws {
        let drawn = try Self.draw(
            "example-ex1-sheet1",
            [
                """
                {"kind": "referenceLine", "id": "a1", "scope": "table", "axisPillId": "p2",
                 "value": \(Self.measure("avg")), "label": {"mode": "computation"}, "confidence": 0.95}
                """,
                """
                {"kind": "referenceLine", "id": "a2", "scope": "pane", "axisPillId": "p2",
                 "value": {"source": "constant", "value": 4000}, "label": {"mode": "value"}}
                """,
            ], mode: mode)
        #expect(Set(drawn.annotations.map(\.item)) == ["a1", "a2"])
        try Snapshot.verify(drawn.scene, named: "analytics-reference-line-\(mode.rawValue)")
    }

    @Test(arguments: Mode.allCases)
    func `reference band`(mode: Mode) throws {
        let drawn = try Self.draw(
            "example-ex1-sheet1",
            [
                """
                {"kind": "referenceBand", "id": "a1", "scope": "table", "axisPillId": "p2",
                 "from": \(Self.measure("min")), "to": \(Self.measure("max")), "label": {"mode": "value"}}
                """
            ], mode: mode)
        // Table scope: the band is shaded (and hovered) in each of the three panes
        #expect(drawn.annotations.count == 3)
        #expect(Set(drawn.annotations.map(\.pane)).count == 3)
        try Snapshot.verify(drawn.scene, named: "analytics-reference-band-\(mode.rawValue)")
    }

    @Test(arguments: Mode.allCases)
    func `distribution band`(mode: Mode) throws {
        let drawn = try Self.draw(
            "example-ex1-sheet1",
            [
                """
                {"kind": "distributionBand", "id": "a1", "scope": "table", "axisPillId": "p2",
                 "distribution": {"type": "percentiles", "values": [20, 80]}, "symmetric": false,
                 "label": {"mode": "computation"}}
                """,
                """
                {"kind": "distributionBand", "id": "a2", "scope": "table", "axisPillId": "p2",
                 "distribution": {"type": "stdDev", "factors": [-1, 1], "sample": true},
                 "symmetric": false, "label": {"mode": "none"}}
                """,
            ], mode: mode)
        #expect(Set(drawn.annotations.map(\.item)) == ["a1", "a2"])
        try Snapshot.verify(drawn.scene, named: "analytics-distribution-\(mode.rawValue)")
    }

    // MARK: example-ex6-sheet1: SUM(Profit) against SUM(Sales) per customer

    @Test(arguments: Mode.allCases)
    func `trend line`(mode: Mode) throws {
        let drawn = try Self.draw(
            "example-ex6-sheet1",
            [
                """
                {"kind": "trendLine", "id": "a1", "model": {"type": "linear"}, "perColor": true,
                 "confidenceBands": true, "forceZeroIntercept": false}
                """
            ], mode: mode)
        let trend = try #require(drawn.annotations.first)
        #expect(trend.stats != nil)
        // The line stays inside its pane
        let pane = try #require(drawn.scene.panes.first?.rect)
        guard case .polyline(let points) = trend.hit else {
            Issue.record("a trend line is a polyline")
            return
        }
        for point in points {
            #expect(point.x >= pane.x - 0.5 && point.x <= pane.x + pane.width + 0.5)
            #expect(point.y >= pane.y - 0.5 && point.y <= pane.y + pane.height + 0.5)
        }
        try Snapshot.verify(drawn.scene, named: "analytics-trend-line-\(mode.rawValue)")
    }

    // MARK: view-subtotals: SUM(Sales) by Region and Category, as bars

    @Test(arguments: Mode.allCases)
    func `subtotals and grand totals`(mode: Mode) throws {
        let drawn = try Self.draw(
            "view-subtotals", [],
            totals: Totals(
                rowGrandTotals: false, columnGrandTotals: true, rowGrandTotalsAt: .right,
                columnGrandTotalsAt: .bottom, using: .sum),
            mode: mode)
        let labels = (drawn.scene.under + drawn.scene.over).compactMap { shape -> String? in
            if case .text(let text) = shape { return text.text }
            return nil
        }
        #expect(labels.contains(grandTotalLabel))
        #expect(labels.contains(subtotalLabel))
        try Snapshot.verify(drawn.scene, named: "analytics-totals-\(mode.rawValue)")
    }
}
