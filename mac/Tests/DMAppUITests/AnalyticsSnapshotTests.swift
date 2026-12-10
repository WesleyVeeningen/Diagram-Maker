import AppKit
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// The Analytics pane, the drop-target panel and the dialogs, light and dark, drawn offscreen
/// and compared with the committed images
@MainActor @Suite(.serialized) struct AnalyticsSnapshotTests {
    nonisolated static let themes: [(String, NSAppearance.Name)] = [
        ("light", .aqua), ("dark", .darkAqua),
    ]

    let dataSource = SampleWorkbook.workbook.dataSources[0]

    func pane(_ workbook: Workbook) -> some View {
        let model = AnalyticsModel(session: FakeSession(workbook: workbook))
        return AnalyticsPane(sheet: workbook.sheets[0], dataSource: dataSource)
            .environment(\.analytics, model)
            .frame(width: Tokens.Layout.dataPaneWidth)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.panel)
            .font(.ui())
    }

    @Test(arguments: themes)
    func `the Analytics pane with nothing in the view`(theme: String, appearance: NSAppearance.Name)
        throws
    {
        let bitmap = try Snapshot.render(
            pane(analyticsWorkbook()), size: CGSize(width: 236, height: 470),
            appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-pane-\(theme)")
    }

    /// An average line, a trend line and grand totals with subtotals: the list under the palette
    @Test(arguments: themes)
    func `the Analytics pane listing what the view shows`(
        theme: String, appearance: NSAppearance.Name
    ) throws {
        let workbook = analyticsWorkbook { sheet in
            sheet.rows[0].subtotals = true
            sheet.totals.columnGrandTotals = true
            sheet.analytics = [
                .referenceLine(
                    ReferenceLine(
                        placement: AxisPlacement(id: "a1", scope: .pane, axisPillId: "p3"),
                        value: .measure(
                            MeasureValue(field: "sales", aggregation: .sum, computation: .avg)),
                        label: .value)),
                .trendLine(
                    TrendLine(
                        id: "a2", model: .linear, perColor: true, confidenceBands: true,
                        forceZeroIntercept: false)),
            ]
        }
        let bitmap = try Snapshot.render(
            pane(workbook), size: CGSize(width: 236, height: 560), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-pane-items-\(theme)")
    }

    func card(_ key: PaletteItem.Key, over: AnalyticsDropTarget?, trendable: Bool = false)
        -> some View
    {
        let context = dropContext(
            analyticsWorkbook().sheets[0], dataSource, analyticsInput(trendable: trendable))
        let item = PaletteItem.named(key)
        return ZStack(alignment: .top) {
            Theme.canvas.opacity(0.7)
            AnalyticsTargetCard(
                item: item, offers: targetsFor(item, context), over: over, mode: .pointer,
                drop: { _ in }, cancel: {}
            )
            .padding(.horizontal, Tokens.space[6])
            .padding(.top, Tokens.space[7])
        }
        .background(Theme.canvas)
        .font(.ui())
    }

    /// Average Line over SUM(Sales), the pointer on Pane
    @Test(arguments: themes)
    func `the drop targets of an axis item`(theme: String, appearance: NSAppearance.Name) throws {
        let bitmap = try Snapshot.render(
            card(.average, over: .axis(pillId: "p3", scope: .pane)),
            size: CGSize(width: 480, height: 170), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-targets-axis-\(theme)")
    }

    /// Totals on Region and Segment: Row Grand Totals says why it can't
    @Test(arguments: themes)
    func `the drop targets of Totals`(theme: String, appearance: NSAppearance.Name) throws {
        let bitmap = try Snapshot.render(
            card(.totals, over: .totals(.subtotals)), size: CGSize(width: 480, height: 190),
            appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-targets-totals-\(theme)")
    }

    /// Trend Line on bars: every model is off, for one reason said once
    @Test(arguments: themes)
    func `the drop targets of a trend line with no scatter`(
        theme: String, appearance: NSAppearance.Name
    ) throws {
        let bitmap = try Snapshot.render(
            card(.trend, over: nil), size: CGSize(width: 480, height: 230),
            appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-targets-trend-\(theme)")
    }

    /// A constant line with a custom label and a 0–100 percentile band in the same dialog style
    @Test(arguments: themes)
    func `the reference line dialog`(theme: String, appearance: NSAppearance.Name) throws {
        let workbook = analyticsWorkbook()
        let line = AnalyticsItem.referenceLine(
            ReferenceLine(
                placement: AxisPlacement(id: "a1", scope: .table, axisPillId: "p3"),
                value: .measure(MeasureValue(field: "sales", aggregation: .sum, computation: .avg)),
                label: .custom(text: "<Computation>: <Value>"), confidence: 0.95))
        let dialog = AnalyticsItemDialog(
            item: line, sheet: workbook.sheets[0], dataSource: dataSource,
            parameters: workbook.parameters, apply: { _ in }, cancel: {})
        let bitmap = try Snapshot.render(
            dialog, size: CGSize(width: 460, height: 400), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-dialog-line-\(theme)")
    }

    @Test(arguments: themes)
    func `the distribution band dialog`(theme: String, appearance: NSAppearance.Name) throws {
        let workbook = analyticsWorkbook()
        let band = AnalyticsItem.distributionBand(
            DistributionBand(
                placement: AxisPlacement(id: "a1", scope: .pane, axisPillId: "p3"),
                distribution: .stdDev(factors: [-1, 1], sample: true), symmetric: true,
                label: .none))
        let dialog = AnalyticsItemDialog(
            item: band, sheet: workbook.sheets[0], dataSource: dataSource,
            parameters: workbook.parameters, apply: { _ in }, cancel: {})
        let bitmap = try Snapshot.render(
            dialog, size: CGSize(width: 460, height: 380), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-dialog-distribution-\(theme)")
    }

    @Test(arguments: themes)
    func `the trend line dialog`(theme: String, appearance: NSAppearance.Name) throws {
        let workbook = analyticsWorkbook()
        let trend = AnalyticsItem.trendLine(
            TrendLine(
                id: "a1", model: .polynomial(degree: 3), perColor: true, confidenceBands: true,
                forceZeroIntercept: false))
        let dialog = AnalyticsItemDialog(
            item: trend, sheet: workbook.sheets[0], dataSource: dataSource,
            parameters: workbook.parameters, apply: { _ in }, cancel: {})
        let bitmap = try Snapshot.render(
            dialog, size: CGSize(width: 460, height: 320), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-dialog-trend-\(theme)")
    }

    @Test(arguments: themes)
    func `the totals dialog`(theme: String, appearance: NSAppearance.Name) throws {
        var totals = analyticsWorkbook().sheets[0].totals
        totals.columnGrandTotals = true
        let dialog = AnalyticsTotalsDialog(
            totals: totals, subtotals: true, canSubtotal: true, apply: { _, _ in }, cancel: {})
        let bitmap = try Snapshot.render(
            dialog, size: CGSize(width: 460, height: 340), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "analytics-dialog-totals-\(theme)")
    }
}
