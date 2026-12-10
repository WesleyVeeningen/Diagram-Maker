import AppKit
import DMShowMe
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// The Marks card and the Show Me panel, light and dark, drawn offscreen and compared with the
/// committed images
@MainActor @Suite(.serialized) struct MarksSnapshotTests {
    nonisolated static let themes: [(String, NSAppearance.Name)] = [
        ("light", .aqua), ("dark", .darkAqua),
    ]

    func card(_ workbook: Workbook) -> some View {
        let controller = DragController(session: FakeSession(workbook: workbook))
        return MarksCard(sheet: workbook.sheets[0], dataSource: workbook.dataSources[0])
            .environment(\.dragController, controller)
            .frame(width: Tokens.Layout.cardsWidth)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.panel)
            .font(.ui())
    }

    /// Bars with Category on Color and Profit on Tooltip, Automatic naming Bar
    @Test(arguments: themes)
    func `the Marks card with fields on its wells`(theme: String, appearance: NSAppearance.Name)
        throws
    {
        let workbook = marksWorkbook { sheet in
            sheet.rows = [Pill(id: "p1", field: "region")]
            sheet.columns = [Pill(id: "p2", field: "sales", aggregation: .sum)]
            sheet.layers[0].encodings.color = Pill(id: "p3", field: "category")
            sheet.layers[0].encodings.tooltip = [Pill(id: "p4", field: "profit", aggregation: .sum)]
        }
        let bitmap = try Snapshot.render(
            card(workbook), size: CGSize(width: 196, height: 300), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "marks-card-\(theme)")
    }

    /// Two measures on Columns: All and a tab per measure, SUM(Profit) with its own circles
    @Test(arguments: themes)
    func `the Marks card with a card per measure`(theme: String, appearance: NSAppearance.Name)
        throws
    {
        let bitmap = try Snapshot.render(
            card(twoMeasuresWorkbook(profitHasOwnCard: true)),
            size: CGSize(width: 196, height: 260), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "marks-card-tabs-\(theme)")
    }

    /// Order Date and Sales in the view: continuous lines is the best pick, maps and the
    /// histogram are dimmed
    @Test(arguments: themes)
    func `the Show Me panel`(theme: String, appearance: NSAppearance.Name) throws {
        let workbook = marksWorkbook { sheet in
            sheet.columns = [Pill(id: "p1", field: "order_date", date: .part(.year))]
            sheet.rows = [Pill(id: "p2", field: "sales", aggregation: .sum)]
        }
        let panel = ShowMePanel(
            sheet: workbook.sheets[0], dataSource: workbook.dataSources[0], apply: { _ in },
            close: {}
        )
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.raised)
        .font(.ui())
        let bitmap = try Snapshot.render(
            panel, size: CGSize(width: 344, height: 550), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "showme-panel-\(theme)")
    }
}
