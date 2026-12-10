import DMCalc
import DMCore
import DMQuery
import DMSpec
import Foundation
import Testing

@testable import DMCompiler

/// Parameters, bins, groups, sets and drilling end to end (port of src/calc/params/duckdb.test.ts):
/// build the spec with the same helpers the data pane uses, compile it, run the SQL on native
/// DuckDB over `fixtures/orders.csv`, and check the marks against the numbers the web's test has.
/// Serialized: each query opens its own engine, and many at once starve the thread pool.
@Suite(.serialized) struct ParamsOnDuckDBTests {
    // MARK: Helpers

    private func field(_ id: Id) -> Field { findField(ordersDataSource, id)! }

    private func baseWorkbook() throws -> Workbook {
        try addSheet(
            try addDataSource(createWorkbook(), ordersDataSource),
            NewSheet(dataSourceId: "orders", id: "s1", name: "Sheet 1"))
    }

    /// Adds a field the way the data pane does and gives back its id
    private func adding(_ field: Field, to workbook: Workbook) throws -> (Workbook, Id) {
        let next = try addField(workbook, "orders", field)
        return (next, next.dataSources[0].fields.last!.id)
    }

    private func put(
        _ workbook: Workbook, _ fieldId: Id, _ shelf: ShelfName, count: Bool = false
    ) throws -> Workbook {
        try addFieldToShelf(
            workbook, "s1", fieldId, .shelf(shelf), NewPill(aggregation: count ? .count : nil))
    }

    /// The first sheet compiled with the workbook's parameters, run
    private func marks(_ workbook: Workbook) async throws -> (CompiledView, [JSONValue]) {
        let result = compile(
            workbook.sheets[0], workbook.dataSources[0],
            options: CompileOptions(parameters: workbook.parameters))
        let view = try #require(
            result.view, "compile failed: \(result.diagnostics.map(\.message))")
        return (view, try await DuckDB.rows(of: try #require(view.sql)))
    }

    /// d0 → m0 of every mark, money rounded to cents
    private func byFirstDimension(_ workbook: Workbook) async throws -> [String: Double] {
        let (_, rows) = try await marks(workbook)
        var result: [String: Double] = [:]
        for row in rows {
            result[text(row["d0"])] = ((row["m0"]?.numberValue ?? 0) * 100).rounded() / 100
        }
        return result
    }

    private func text(_ value: JSONValue?) -> String {
        switch value {
        case .string(let text)?: text.string
        case .number(let number)?: jsString(number)
        case .bool(let flag)?: flag ? "true" : "false"
        default: "null"
        }
    }

    private let topNParameter = NewParameter(
        id: "top_n", name: "Top N", dataType: .integer, value: 3,
        allowed: .range(min: .number(1), max: .number(12), step: 1))

    // MARK: Bins

    /// duckdb: select floor(sales/100)*100, count(sales) from 'orders.csv' group by 1
    private let byHundred: [String: Double] = [
        "0": 23, "100": 8, "200": 4, "300": 3, "500": 2, "700": 1, "800": 4, "1000": 1,
        "1100": 1, "1200": 2, "1700": 1,
    ]

    @Test func `vizql Ex 12: the histogram example counts each bucket of 100`() async throws {
        let example = try #require(examples.first { $0.id == "ex12" })
        #expect(try await byFirstDimension(example.workbook) == byHundred)
    }

    @Test func `a bin made in the data pane gives the same histogram as binOf`() async throws {
        var (workbook, bin) = try adding(
            newBinField(of: field("sales"), size: .value(100), name: "Sales (bin)"),
            to: try baseWorkbook())
        workbook = try put(put(workbook, bin, .columns), "sales", .rows, count: true)

        // binOf over every order line, worked out here
        var expected: [String: Double] = [:]
        for row in try await DuckDB.rows(of: "SELECT \"sales\" FROM \"dsv_orders\"") {
            guard let sales = row["sales"]?.numberValue else { continue }
            expected[jsString(binOf(sales, size: 100)!), default: 0] += 1
        }
        let counts = try await byFirstDimension(workbook)
        #expect(counts == expected)
        #expect(counts == byHundred)
    }

    @Test func `a bin takes its size from a parameter, and a new value is a new query`()
        async throws
    {
        var workbook = try addParameter(
            try baseWorkbook(),
            NewParameter(
                id: "bin_size", name: "Bin size", dataType: .integer, value: 500,
                allowed: .range(min: .number(100), max: .number(1000), step: 100)))
        let bin: Id
        (workbook, bin) = try adding(
            newBinField(
                of: field("sales"), size: .parameter(ParameterRef(parameter: "bin_size")),
                name: "Sales (bin)"),
            to: workbook)
        workbook = try put(put(workbook, bin, .columns), "sales", .rows, count: true)

        // duckdb: select floor(sales/500)*500, count(*) from 'orders.csv' group by 1
        #expect(
            try await byFirstDimension(workbook) == ["0": 38, "500": 7, "1000": 4, "1500": 1])
        let thousand = try setParameterValue(workbook, "bin_size", 1000)
        #expect(try await byFirstDimension(thousand) == ["0": 45, "1000": 5])
    }

    // MARK: Groups

    /// duckdb: select region, sum(sales) from 'orders.csv' group by 1
    /// East 4073, North 2832.8, South 2651.6, West 6440.35
    private func grouped(includeOther: Bool) async throws -> [String: Double] {
        var (workbook, id) = try adding(
            newGroupField(
                of: field("region"),
                groups: [FieldGroup(label: "North & East", members: ["North", "East"])],
                includeOther: includeOther, name: "Region (group)"),
            to: try baseWorkbook())
        workbook = try put(put(workbook, id, .rows), "sales", .columns)
        return try await byFirstDimension(workbook)
    }

    @Test func `a group maps members to a label and keeps the rest as they are`() async throws {
        #expect(
            try await grouped(includeOther: false)
                == ["North & East": 6905.8, "South": 2651.6, "West": 6440.35])
    }

    @Test func `a group puts the rest in Other when Include Other is on`() async throws {
        #expect(
            try await grouped(includeOther: true) == ["North & East": 6905.8, "Other": 9091.95])
    }

    @Test func `a group takes a null member like any other (city, ORD-1043)`() async throws {
        var (workbook, id) = try adding(
            newGroupField(
                of: field("city"), groups: [FieldGroup(label: "Unknown", members: [.null])],
                includeOther: true, name: "City (group)"),
            to: try baseWorkbook())
        workbook = try put(put(workbook, id, .rows), "sales", .columns, count: true)
        // One order line has no city
        #expect(try await byFirstDimension(workbook) == ["Unknown": 1, "Other": 49])
    }

    // MARK: Sets

    private func withSet(
        _ definition: SetDefinition, of: Id = "region", workbook: Workbook? = nil,
        name: String = "My set"
    ) throws -> (Workbook, Id) {
        try adding(
            newSetField(of: field(of), definition: definition, name: name),
            to: try workbook ?? baseWorkbook())
    }

    /// In / Out on Rows, SUM(Sales) on Columns
    private func inOut(_ workbook: Workbook, _ id: Id) async throws -> [String: Double] {
        try await byFirstDimension(try put(put(workbook, id, .rows), "sales", .columns))
    }

    @Test func `a fixed set is In and Out`() async throws {
        let (workbook, id) = try withSet(.fixed(members: ["West", "East"]))
        #expect(try await inOut(workbook, id) == ["In": 10513.35, "Out": 5484.4])
    }

    @Test func `a conditional set keeps the members whose aggregate passes`() async throws {
        // East 4073 and West 6440.35 are above 3000
        let (workbook, id) = try withSet(
            .condition(
                .compare(
                    CompareCondition(
                        by: "sales", aggregation: .sum, op: .greater, value: .value(3000))
                )))
        #expect(try await inOut(workbook, id) == ["In": 10513.35, "Out": 5484.4])
        let (view, _) = try await marks(try put(put(workbook, id, .rows), "sales", .columns))
        #expect(view.sql?.contains("\"$set_\(id.string)\" AS (") == true)
    }

    @Test func `a formula condition works too`() async throws {
        let (workbook, id) = try withSet(
            .condition(.formula(FormulaCondition(formula: "SUM([Sales]) < 2700"))))
        #expect(try await inOut(workbook, id) == ["In": 2651.6, "Out": 13346.15])
    }

    /// Customers on Rows with the set on Columns: which customers are In
    private func inCustomers(_ workbook: Workbook, setId: Id) async throws -> [String] {
        let (view, rows) = try await marks(workbook)
        func column(_ fieldId: Id) -> String {
            view.plan.columns.first { $0.field == fieldId && $0.role == .dimension }!.name
        }
        return
            rows
            .filter { text($0[column(setId)]) == "In" }
            .map { text($0[column("customer_name")]) }
            .sorted()
    }

    @Test func `a parameter-driven Top N set follows the parameter`() async throws {
        let (workbook, id) = try withSet(
            .topN(
                TopN(
                    direction: .top, n: .parameter(ParameterRef(parameter: "top_n")), by: "sales",
                    aggregation: .sum)),
            of: "customer_name", workbook: try addParameter(try baseWorkbook(), topNParameter))
        let view = try put(
            put(put(workbook, "customer_name", .rows), id, .columns), "sales", .columns)

        // duckdb: select customer_name, sum(sales) from 'orders.csv' group by 1 order by 2 desc
        #expect(
            try await inCustomers(view, setId: id)
                == ["Hiro Tanaka", "Jonas Müller", "Mateo Alvarez"])
        #expect(
            try await inCustomers(try setParameterValue(view, "top_n", 1), setId: id)
                == ["Jonas Müller"])
        #expect(
            try await inCustomers(try setParameterValue(view, "top_n", 5), setId: id).count == 5)

        // Bottom 2: Gustavo Peña 274, Eva Lindqvist 363.3
        let (bottom, bottomId) = try withSet(
            .topN(TopN(direction: .bottom, n: .value(2), by: "sales", aggregation: .sum)),
            of: "customer_name")
        #expect(try await inOut(bottom, bottomId)["In"] == 637.3)
    }

    private func keepIn(_ id: Id) -> Filter {
        Filter(
            id: "f", field: id, stage: .dimension,
            condition: .list(ListCondition(values: [true], exclude: false)))
    }

    private func customers(_ workbook: Workbook) async throws -> [String] {
        try await marks(workbook).1.map { text($0["d0"]) }.sorted()
    }

    @Test func `a fixed set as a filter keeps its members`() async throws {
        let (workbook, id) = try withSet(.fixed(members: ["West", "East"]))
        let view = try addFilter(
            try put(put(workbook, "region", .rows), "sales", .columns), "s1", keepIn(id))
        #expect(try await byFirstDimension(view) == ["East": 4073, "West": 6440.35])
    }

    @Test func `a Top N set by a parameter as a filter keeps the top customers`() async throws {
        let (workbook, id) = try withSet(
            .topN(
                TopN(
                    direction: .top, n: .parameter(ParameterRef(parameter: "top_n")), by: "sales",
                    aggregation: .sum)),
            of: "customer_name", workbook: try addParameter(try baseWorkbook(), topNParameter))
        let view = try addFilter(
            try put(put(workbook, "customer_name", .rows), "sales", .columns), "s1", keepIn(id))
        #expect(try await customers(view) == ["Hiro Tanaka", "Jonas Müller", "Mateo Alvarez"])
        #expect(try await customers(try setParameterValue(view, "top_n", 1)) == ["Jonas Müller"])
    }

    @Test func `a Top N filter follows its parameter`() async throws {
        let view = try addFilter(
            try put(
                put(try addParameter(try baseWorkbook(), topNParameter), "customer_name", .rows),
                "sales", .columns),
            "s1",
            Filter(
                id: "f", field: "customer_name", stage: .dimension,
                condition: .topN(
                    TopN(
                        direction: .top, n: .parameter(ParameterRef(parameter: "top_n")),
                        by: "sales", aggregation: .sum))))
        #expect(try await customers(view) == ["Hiro Tanaka", "Jonas Müller", "Mateo Alvarez"])
        // duckdb: Jonas Müller 3145.7, Mateo Alvarez 2245.9, Hiro Tanaka 1880.3
        #expect(
            try await customers(try setParameterValue(view, "top_n", 2))
                == ["Jonas Müller", "Mateo Alvarez"])
    }

    @Test func `two sets on the same field combine`() async throws {
        let (withA, a) = try withSet(.fixed(members: ["West", "East"]))
        let (workbook, b) = try withSet(
            .condition(
                .compare(
                    CompareCondition(by: "sales", aggregation: .sum, op: .less, value: .value(5000))
                )),
            workbook: withA, name: "Small regions")
        func combined(_ op: SetCombination) async throws -> Double? {
            let (next, id) = try withSet(
                .combined(CombinedSet(left: a, right: b, op: op)), workbook: workbook,
                name: "C \(op.rawValue)")
            return try await inOut(next, id)["In"]
        }
        // A = {East, West}, B = {East, North, South}
        #expect(try await combined(.union) == 15997.75)
        #expect(try await combined(.intersect) == 4073)
        #expect(try await combined(.leftExcept) == 6440.35)
        #expect(try await combined(.rightExcept) == 5484.4)
    }

    @Test func `a set is a boolean in a calc`() async throws {
        let (top, id) = try withSet(
            .topN(TopN(direction: .top, n: .value(2), by: "sales", aggregation: .sum)),
            of: "customer_name")
        let name = findField(top.dataSources[0], id)!.name.string
        let workbook = try addCalculatedField(
            top, "orders",
            NewCalculatedField(
                id: "who", name: "Who",
                formula: JSString("IF [\(name)] THEN [Customer Name] ELSE \"Other\" END"),
                dataType: .string, role: .dimension))
        let result = try await byFirstDimension(
            try put(put(workbook, "who", .rows), "sales", .columns))
        #expect(result["Jonas Müller"] == 3145.7)
        #expect(result["Mateo Alvarez"] == 2245.9)
        // Everything else: the total of 15997.75 less the two
        #expect(result["Other"] == 10606.15)
    }

    // MARK: Parameters

    @Test func `a list parameter swaps a dimension (calculations.md §5)`() async throws {
        var workbook = try addParameter(
            try baseWorkbook(),
            NewParameter(
                id: "by", name: "Break down by", dataType: .string, value: "Region",
                allowed: .list(values: [
                    ParameterListValue(value: "Region"), ParameterListValue(value: "Category"),
                ])))
        workbook = try addCalculatedField(
            workbook, "orders",
            NewCalculatedField(
                id: "breakdown", name: "Breakdown",
                formula:
                    "CASE [Parameters].[Break down by] WHEN \"Region\" THEN [Region] WHEN \"Category\" THEN [Category] END",
                dataType: .string, role: .dimension))
        workbook = try put(put(workbook, "breakdown", .rows), "sales", .columns)
        #expect(
            try await byFirstDimension(workbook).keys.sorted()
                == ["East", "North", "South", "West"])
        let byCategory = try setParameterValue(workbook, "by", "Category")
        #expect(
            try await byFirstDimension(byCategory).keys.sorted()
                == ["Furniture", "Office Supplies", "Technology"])
    }

    @Test func `a parameter gives a reference line its value`() throws {
        let parameters = [
            Parameter(id: "target", name: "Target", dataType: .float, value: 2500, allowed: .all)
        ]
        #expect(try analyticsConstant(.parameter("target"), parameters)?.get() == 2500)
        #expect(try analyticsConstant(.constant(3), parameters)?.get() == 3)
    }

    // MARK: Drill

    private func sheet(_ workbook: Workbook) -> Sheet { workbook.sheets[0] }

    @Test func `a date drills YEAR to QUARTER to MONTH and back`() async throws {
        var workbook = try put(put(try baseWorkbook(), "order_date", .columns), "sales", .rows)
        let year = sheet(workbook).columns[0].id
        #expect(drillControl(workbook, sheetId: "s1", pillId: year) == .down)
        let dates = try await DuckDB.rows(of: "SELECT \"order_date\" FROM \"dsv_orders\"")
            .compactMap { $0["order_date"]?.text }
        #expect(try await marks(workbook).1.count == Set(dates.map { $0.prefix(4) }).count)

        workbook = try drill(workbook, sheetId: "s1", pillId: year)
        let quarter = sheet(workbook).columns[1]
        #expect(quarter.date == .part(.quarter))
        #expect(drillControl(workbook, sheetId: "s1", pillId: year) == .up)
        let quarters = Set(
            dates.map { date in
                let month = Int(date.dropFirst(5).prefix(2))!
                return "\(date.prefix(4))-\((month + 2) / 3)"
            })
        #expect(try await marks(workbook).1.count == quarters.count)

        workbook = try drillDown(workbook, "s1", quarter.id)
        #expect(
            sheet(workbook).columns.map(\.date) == [.part(.year), .part(.quarter), .part(.month)])
        #expect(try await marks(workbook).1.count == Set(dates.map { $0.prefix(7) }).count)

        // Up from the top removes both deeper levels
        workbook = try drill(workbook, sheetId: "s1", pillId: year)
        #expect(sheet(workbook).columns.count == 1)
        #expect(try await marks(workbook).1.count == 2)
    }

    @Test func `a geo hierarchy made by dropping fields: Region to State to City`() async throws {
        var workbook = try dropOnField(
            try baseWorkbook(), dataSourceId: "orders", dragged: "state", target: "region",
            name: "Geography")
        workbook = try dropOnField(
            workbook, dataSourceId: "orders", dragged: "city", target: "state")
        #expect(
            workbook.dataSources[0].hierarchies
                == [Hierarchy(id: "h1", name: "Geography", levels: ["region", "state", "city"])])

        workbook = try put(put(workbook, "region", .rows), "sales", .columns)
        let region = sheet(workbook).rows[0].id
        #expect(try await byFirstDimension(workbook).count == 4)

        let places = try await DuckDB.rows(
            of: "SELECT \"region\", \"state\", \"city\" FROM \"dsv_orders\"")
        func distinct(_ keys: [String]) -> Int {
            Set(places.map { row in keys.map { text(row[$0]) }.joined(separator: "|") })
                .count
        }

        workbook = try drill(workbook, sheetId: "s1", pillId: region)
        let state = sheet(workbook).rows[1]
        #expect(state.field == "state")
        #expect(try await marks(workbook).1.count == distinct(["region", "state"]))

        workbook = try drill(workbook, sheetId: "s1", pillId: state.id)
        #expect(try await marks(workbook).1.count == distinct(["region", "state", "city"]))
        #expect(drillControl(workbook, sheetId: "s1", pillId: sheet(workbook).rows[2].id) == nil)

        workbook = try drillUp(workbook, "s1", state.id)
        #expect(sheet(workbook).rows.map(\.field) == ["region", "state"])
        workbook = try drill(workbook, sheetId: "s1", pillId: region)
        #expect(sheet(workbook).rows.map(\.field) == ["region"])
        #expect(
            try await byFirstDimension(workbook)
                == ["East": 4073, "North": 2832.8, "South": 2651.6, "West": 6440.35])
    }
}

extension JSONValue {
    fileprivate var numberValue: Double? {
        if case .number(let number) = self { return number }
        return nil
    }
}
