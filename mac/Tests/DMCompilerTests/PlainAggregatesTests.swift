import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// The plain aggregates of `fixtures/expected`, reproduced: the compiler's SQL, run on native
/// DuckDB over `fixtures/orders.csv`, gives the numbers the reference calculation wrote.
/// (The others in that folder need calculations, LODs, table calcs, filters or totals: #98,
/// #106, #107, #93, #109.)
@Suite struct PlainAggregatesTests {
    struct Case: CustomTestStringConvertible, Sendable {
        var name: String
        var rows: [String]
        var measures: [(field: String, aggregation: String)]
        /// How far a number may be from the reference: money is rounded to 2 decimals there,
        /// ratios and averages to 4
        var tolerance: Double
        var testDescription: String { name }
    }

    static let cases: [Case] = [
        Case(
            name: "sales-by-region", rows: ["region"], measures: [("sales", "sum")],
            tolerance: 0.005),
        Case(
            name: "avg-discount-by-sub-category", rows: ["sub_category"],
            measures: [("discount", "avg")], tolerance: 0.00005),
        Case(
            name: "orders-by-segment", rows: ["segment"],
            measures: [("order_id", "countd"), ("order_id", "count"), ("quantity", "sum")],
            tolerance: 0.005),
        Case(name: "sales-by-city", rows: ["city"], measures: [("sales", "sum")], tolerance: 0.005),
        Case(
            name: "sales-profit-by-region-category", rows: ["region", "category"],
            measures: [("sales", "sum"), ("profit", "sum")], tolerance: 0.005),
    ]

    @Test(
        .enabled(if: DuckDB.executable != nil || DuckDB.required, "needs the duckdb tool"),
        arguments: cases)
    func `reproduces the reference answer`(_ plain: Case) throws {
        let expected = try Fixtures.json("expected/\(plain.name).json")
        let reference = try #require(expected["result"]?.array)

        let sheet = try TestSheets.sheet(
            columns: [],
            rows: plain.rows.enumerated().map { TestSheets.pill("r\($0.offset)", $0.element) }
                + plain.measures.enumerated().map {
                    // A dimension counted is a pill converted to a measure
                    TestSheets.pill(
                        "m\($0.offset)", $0.element.field, aggregation: $0.element.aggregation,
                        extra: "\"role\": \"measure\"")
                })
        // Rows and measures on one shelf is a table of numbers: discrete first, then continuous
        let view = try TestSheets.view(sheet)
        let native = try DuckDB.rows(of: try #require(view.sql), dataSource: TestSheets.orders)

        #expect(native.count == reference.count)
        // The result has d0.. then m0.., the reference has the same values in the same order
        for (row, want) in zip(native, reference) {
            guard case .object(let got) = row, case .object(let wanted) = want else {
                Issue.record("a row is not an object")
                continue
            }
            let values = got.entries.map(\.value)
            let expectedValues = wanted.entries.map(\.value)
            #expect(values.count == expectedValues.count)
            for (value, expectedValue) in zip(values, expectedValues) {
                #expect(
                    matches(value, expectedValue, tolerance: plain.tolerance),
                    "\(plain.name): \(value) is not \(expectedValue)")
            }
        }
    }

    /// Numbers within the tolerance, text equal. The reference writes years as text.
    private func matches(_ value: JSONValue, _ reference: JSONValue, tolerance: Double) -> Bool {
        switch (value, reference) {
        case (.number(let a), .number(let b)): abs(a - b) <= tolerance
        case (.number(let a), .string(let b)): jsString(a) == b.string
        case (.string(let a), .string(let b)): a == b
        default: value == reference
        }
    }
}
