import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// Totals, run for real: the compiler's totals query on native DuckDB over `fixtures/orders.csv`.
/// Automatic totals re-aggregate the underlying rows of the surviving marks, so an average or a
/// distinct count over the whole table comes out as the reference calculation wrote it, not as an
/// aggregate of the marks.
@Suite struct GrandTotalsTests {
    static let measures: [(name: String, field: String, aggregation: String)] = [
        ("count_rows", "order_id", "count"),
        ("countd_orders", "order_id", "countd"),
        ("countd_customers", "customer_name", "countd"),
        ("sum_sales", "sales", "sum"),
        ("sum_quantity", "quantity", "sum"),
        ("sum_profit", "profit", "sum"),
        ("count_profit", "profit", "count"),
        ("avg_discount", "discount", "avg"),
        ("min_order_date", "order_date", "min"),
        ("max_order_date", "order_date", "max"),
    ]

    static let grandTotals = """
        {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
        """

    /// Region on Rows, every measure of the reference next to it, Column Grand Totals on
    static func sheet(filters: [String] = []) throws -> Sheet {
        try TestSheets.sheet(
            rows: [TestSheets.pill("r0", "region")]
                + measures.enumerated().map {
                    TestSheets.pill(
                        "m\($0.offset)", $0.element.field, aggregation: $0.element.aggregation,
                        extra: "\"role\": \"measure\"")
                },
            filters: filters, totals: grandTotals)
    }

    @Test func `the grand total row reproduces fixtures/expected/grand-totals.json`() async throws {
        let expected = try Fixtures.json("expected/grand-totals.json")
        let reference = try #require(expected["result"]?.array?.first)

        let view = try TestSheets.view(try Self.sheet())
        let step = try #require(view.plan.totals)
        #expect(step.rowLevels == [0])
        #expect(view.diagnostics.isEmpty)
        let rows = try await DuckDB.rows(of: try #require(step.sql))
        // One grouping set, the grand total: every dimension totalled over
        #expect(rows.count == 1)
        let total = try #require(rows.first)
        #expect(total[groupingColumn] == .number(Double(groupingMask(step.dims, keep: []))))

        let columns = Dictionary(
            uniqueKeysWithValues: view.plan.columns.map { ($0.pills.first!.string, $0.name) })
        for (index, measure) in Self.measures.enumerated() {
            let column = try #require(columns["m\(index)"])
            let got = try #require(total[column])
            let want = try #require(reference[measure.name])
            switch (got, want) {
            case (.number(let a), .number(let b)):
                // Money rounds to 2 decimals in the reference, averages to 4
                #expect(abs(a - b) <= 0.005, "\(measure.name): \(a) is not \(b)")
            default:
                #expect(got == want, "\(measure.name): \(got) is not \(want)")
            }
        }
    }

    /// Step 7 before step 8: a mark the measure filter takes away never counts in a total
    @Test func `a total only counts the marks the measure filter kept`() async throws {
        let filter = """
            {"id": "f1", "field": "sales", "stage": "measure", "aggregation": "sum",
             "condition": {"kind": "range", "min": 3500, "includeNull": false}}
            """
        let view = try TestSheets.view(try Self.sheet(filters: [filter]))
        let marks = try await DuckDB.rows(of: try #require(view.sql))
        let totals = try await DuckDB.rows(of: try #require(view.plan.totals?.sql))
        let sales = try #require(view.plan.columns.first { $0.pills.first?.string == "m3" }).name
        let kept = marks.compactMap { row -> Double? in
            if case .number(let value)? = row[sales] { value } else { nil }
        }
        #expect(kept.count < 4, "the filter keeps only some regions")
        guard case .number(let total)? = totals.first?[sales] else {
            Issue.record("the total is not a number")
            return
        }
        #expect(abs(total - kept.reduce(0, +)) < 0.005)
    }
}
