import DMCore
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Workbooks for the calc editor's tests: the orders data source, one sheet, and calcs that
/// depend on each other
@MainActor
enum CalcFixtures {
    nonisolated static let topN = Parameter(
        id: "top_n", name: "Top N", dataType: .integer, value: .number(10), allowed: .all)

    /// Orders and Sheet 1, no calcs
    static func blank() -> Workbook {
        var workbook = createWorkbook()
        workbook.dataSources = [ordersDataSource]
        workbook.sheets = [emptySheet(id: "s1", name: "Sheet 1", dataSourceId: "orders")]
        workbook.order = ["s1"]
        return workbook
    }

    /// - Profit Ratio = SUM([Profit]) / SUM([Sales]), aggregate
    /// - Margin = [Profit Ratio] * 100, reads Profit Ratio
    /// - Unit Price = [Sales] / [Quantity], row level
    /// - Price Band = IF unit price > 100 THEN "high" ..., reads Unit Price (bare and any case)
    static func withCalcs() throws -> Workbook {
        var workbook = blank()
        for (id, name, formula) in [
            ("profit_ratio", "Profit Ratio", "SUM([Profit]) / SUM([Sales])"),
            ("margin", "Margin", "[Profit Ratio] * 100"),
            ("unit_price", "Unit Price", "[Sales] / [Quantity]"),
            (
                "price_band", "Price Band",
                "IF [unit price] > 100 THEN \"high\" // [Unit Price] in a comment\nELSE \"low\" END"
            ),
        ] {
            workbook = try add(workbook, id: id, name: name, formula: formula)
        }
        workbook.parameters = [topN]
        return workbook
    }

    static func add(_ workbook: Workbook, id: String, name: String, formula: String) throws
        -> Workbook
    {
        let dataSource = try #require(findDataSource(workbook, "orders"))
        let analysis = analyzeFormula(
            formula, AnalyzeEnv(dataSource: dataSource, parameters: workbook.parameters))
        let shape = try #require(analysis.shape, "\(name) does not check")
        return try addCalculatedField(
            workbook, "orders",
            NewCalculatedField(
                id: Id(id), name: JSString(name), formula: JSString(formula),
                dataType: shape.dataType, role: shape.role, kind: shape.kind,
                defaultAggregation: shape.defaultAggregation))
    }

    static func field(_ workbook: Workbook, _ id: Id) -> Field? {
        findDataSource(workbook, "orders").flatMap { findField($0, id) }
    }

    static func formula(_ workbook: Workbook, _ id: Id) -> String? {
        guard case .calc(let calc) = field(workbook, id) else { return nil }
        return calc.formula.string
    }

    /// A real session with its own undo manager, the way the document wires one
    static func session(_ workbook: Workbook) -> (WorkbookSession, UndoManager) {
        let undo = UndoManager()
        let session = WorkbookSession(workbook: workbook, undoManager: undo)
        return (session, undo)
    }
}
