import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMCompiler

/// Small sheets over the orders data source, written as JSON so they go through the same strict
/// decoding as a workbook does
enum TestSheets {
    /// The `orders` data source the goldens use: every column field by its id
    static let orders: DataSource = {
        let golden = try! Fixtures.json("golden/compile/example-ex1-sheet1.json")
        return try! DataSource(json: golden["input"]!["dataSource"]!)
    }()

    /// A pill as JSON text: `pill("p1", "sales", aggregation: "sum")`. `extra` is raw JSON members
    /// put after the standard ones, like `"dualAxis": {"synchronized": true}`.
    static func pill(
        _ id: String, _ field: String, aggregation: String? = nil, date: String? = nil,
        kind: String? = nil, extra: String = ""
    ) -> String {
        var members = ["\"id\": \"\(id)\"", "\"field\": \"\(field)\""]
        if let aggregation { members.append("\"aggregation\": \"\(aggregation)\"") }
        if let date { members.append("\"date\": \(date)") }
        if let kind { members.append("\"kind\": \"\(kind)\"") }
        if !extra.isEmpty { members.append(extra) }
        return "{\(members.joined(separator: ", "))}"
    }

    static func part(_ part: String) -> String { "{\"mode\": \"part\", \"part\": \"\(part)\"}" }
    static func trunc(_ level: String) -> String {
        "{\"mode\": \"trunc\", \"level\": \"\(level)\"}"
    }

    static let defaultLayer = """
        {"id": "l1", "markType": "auto", "encodings": {"detail": [], "label": [], "tooltip": []}}
        """

    static func sheet(
        columns: [String] = [], rows: [String] = [], pages: [String] = [],
        measureValues: [String] = [], filters: [String] = [], layers: [String]? = nil,
        showEmptyRows: Bool = false, showEmptyColumns: Bool = false, aggregate: Bool = true,
        stack: String = "auto", totals: String? = nil
    ) throws -> Sheet {
        func list(_ items: [String]) -> String { "[\(items.joined(separator: ", "))]" }
        let totalsJSON =
            totals
                ?? """
                {"columnGrandTotals": false, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
                """
        let text = """
            {"id": "sheet1", "name": "Test", "dataSourceId": "orders", "analytics": [],
             "columns": \(list(columns)), "rows": \(list(rows)), "pages": \(list(pages)),
             "filters": \(list(filters)), "measureValues": \(list(measureValues)),
             "layers": \(list(layers ?? [defaultLayer])),
             "options": {"aggregateMeasures": \(aggregate), "showEmptyColumns": \(showEmptyColumns), "showEmptyRows": \(showEmptyRows), "stack": "\(stack)"},
             "totals": \(totalsJSON)}
            """
        return try Sheet(json: JSONParser.parse(text))
    }

    static func compiled(_ sheet: Sheet, options: CompileOptions = .init()) -> CompileResult {
        compile(sheet, orders, options: options)
    }

    /// The view, or a failed expectation naming the diagnostics
    static func view(_ sheet: Sheet, options: CompileOptions = .init()) throws -> CompiledView {
        let result = compiled(sheet, options: options)
        return try #require(
            result.view, "compile failed: \(result.diagnostics.map(\.message))")
    }
}
