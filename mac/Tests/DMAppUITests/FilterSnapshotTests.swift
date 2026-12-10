import AppKit
import DMCore
import DMSession
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// Every filter dialog tab and each kind of quick filter card, on orders.csv with real members
/// and bounds from DuckDB, drawn offscreen in light and dark
@MainActor @Suite(.serialized) struct FilterSnapshotTests {
    static let themes: [(String, NSAppearance.Name)] = [("light", .aqua), ("dark", .darkAqua)]

    /// The session, with one filter per field these snapshots show
    static func session() async throws -> (WorkbookSession, FilterEditor) {
        let (session, editor, _) = try await filterSession()
        let sheetId = try #require(session.activeSheetId)
        func add(_ filter: Filter) {
            session.apply("Filter") { try addFilter($0, sheetId, filter, id: filter.id) }
        }
        add(
            Filter(
                id: "category", field: "category", stage: .dimension,
                condition: .list(ListCondition(values: ["Technology"], exclude: true))))
        add(
            Filter(
                id: "customer", field: "customer_name", stage: .context,
                condition: .wildcard(
                    WildcardCondition(mode: .contains, pattern: "a", exclude: false))))
        add(
            Filter(
                id: "date", field: "order_date", date: .trunc(.day), stage: .dimension,
                condition: .relativeDate(
                    RelativeDateCondition(
                        unit: .month, mode: .lastN, n: 24, anchor: .text("2024-12-31"),
                        includeNull: false))))
        add(
            Filter(
                id: "quantity", field: "quantity", stage: .dimension,
                condition: .range(RangeCondition(min: .number(2), includeNull: false))))
        add(
            Filter(
                id: "shipped", field: "ship_date", date: .trunc(.day), stage: .dimension,
                condition: .range(RangeCondition(min: .text("2023-03-01"), includeNull: false))))
        add(
            Filter(
                id: "sales", field: "sales", stage: .measure, aggregation: .sum,
                condition: .range(RangeCondition(includeNull: true))))
        return (session, editor)
    }

    // MARK: Dialogs

    nonisolated static let dialogs: [(name: String, filter: Id, tab: DialogTab?, fresh: Bool)] = [
        ("general", "category", .list, false),
        ("wildcard", "customer", .wildcard, false),
        ("condition", "category", .condition, false),
        ("top", "category", .top, false),
        ("relative-dates", "date", .relative, false),
        ("range", "quantity", .range, false),
        ("special", "date", .special, false),
        ("measure", "sales", nil, true),
    ]

    @Test(arguments: dialogs.map(\.name))
    func `filter dialog`(name: String) async throws {
        let spec = try #require(Self.dialogs.first { $0.name == name })
        let (session, editor) = try await Self.session()
        defer { Task { await session.close() } }
        editor.openDialog(spec.filter, fresh: spec.fresh)
        if let tab = spec.tab { editor.dialog?.draft.tab = tab }
        editor.loadDomains()
        await editor.settled()
        let draft = try #require(editor.dialog?.draft)

        for (theme, appearance) in Self.themes {
            let view = FilterDialogContent(
                draft: .constant(draft), domain: editor.loader("dialog"), ok: {}, cancel: {}
            )
            .environment(\.filterToday, "2026-11-18")
            let bitmap = try Snapshot.render(
                view, size: CGSize(width: FilterDialogContent.width, height: 520),
                appearance: appearance)
            try Snapshot.assertMatches(bitmap, named: "filter-dialog-\(name)-\(theme)")
        }
    }

    // MARK: Cards

    nonisolated static let cards: [(name: String, filter: Id, height: CGFloat)] = [
        ("checkbox-list", "category", 150),
        ("range-slider", "quantity", 96),
        ("relative-date", "date", 150),
        ("date-range", "shipped", 96),
        ("wildcard", "customer", 84),
        ("aggregate", "sales", 96),
    ]

    @Test(arguments: cards.map(\.name))
    func `quick filter card`(name: String) async throws {
        let spec = try #require(Self.cards.first { $0.name == name })
        let (session, editor) = try await Self.session()
        defer { Task { await session.close() } }
        editor.loadDomains()
        await editor.settled()
        let dataSource = session.workbook.dataSources[0]
        let filter = try #require(session.activeSheet?.filters.first { $0.id == spec.filter })

        for (theme, appearance) in Self.themes {
            let view = QuickFilterCard(editor: editor, filter: filter, dataSource: dataSource)
                .frame(width: Tokens.Layout.cardsWidth, height: spec.height, alignment: .top)
                .background(Theme.panel)
                .environment(\.filterToday, "2026-11-18")
            let bitmap = try Snapshot.render(
                view, size: CGSize(width: Tokens.Layout.cardsWidth, height: spec.height),
                appearance: appearance)
            try Snapshot.assertMatches(bitmap, named: "quick-filter-\(name)-\(theme)")
        }
    }
}
