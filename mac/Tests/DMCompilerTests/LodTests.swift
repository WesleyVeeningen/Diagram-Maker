import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// LODs on `fixtures/orders.csv` in native DuckDB (port of src/calc/lod/orders.test.ts and
/// plan.test.ts). Expected values come from `fixtures/expected` or from plain SQL written out by
/// hand in the test (GROUP BY and JOIN, no compiler), never from the code under test.
@Suite struct LodTests {
    // MARK: helpers

    private static func escaped(_ text: String) -> String {
        text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(
            of: "\"", with: "\\\"")
    }

    /// A calculated field. Measures sum by default; `agg` makes it an AGG measure.
    static func calc(
        _ id: String, _ name: String, _ formula: String, dataType: String = "float",
        dimension: Bool = false, agg: Bool = false, aggregation: String? = nil
    ) throws -> Field {
        let defaultAggregation = aggregation ?? (agg ? "agg" : dimension ? "countd" : "sum")
        return try Field(
            json: JSONParser.parse(
                """
                {"id": "\(id)", "name": "\(name)", "source": "calc",
                 "formula": "\(escaped(formula))", "dataType": "\(dataType)",
                 "role": "\(dimension ? "dimension" : "measure")",
                 "kind": "\(dimension ? "discrete" : "continuous")",
                 "defaultAggregation": "\(defaultAggregation)"}
                """))
    }

    static func bin(_ id: String, _ name: String, of: String, size: Int) throws -> Field {
        try Field(
            json: JSONParser.parse(
                """
                {"id": "\(id)", "name": "\(name)", "source": "bin", "of": "\(of)", "size": \(size),
                 "dataType": "float", "role": "dimension", "kind": "discrete",
                 "defaultAggregation": "countd"}
                """))
    }

    static func source(_ fields: Field...) -> DataSource {
        var source = TestSheets.orders
        source.fields += fields
        return source
    }

    static func dim(_ id: String, _ field: String, extra: String = "") -> String {
        TestSheets.pill(id, field, extra: extra)
    }

    static func measure(_ id: String, _ field: String, _ aggregation: String) -> String {
        TestSheets.pill(id, field, aggregation: aggregation, extra: "\"role\": \"measure\"")
    }

    static func listFilter(_ id: String, _ field: String, _ stage: String, _ values: [String])
        -> String
    {
        let list = values.map { "\"\($0)\"" }.joined(separator: ", ")
        return """
            {"id": "\(id)", "field": "\(field)", "stage": "\(stage)",
             "condition": {"kind": "list", "values": [\(list)], "exclude": false}}
            """
    }

    static func rangeFilter(
        _ id: String, _ field: String, _ stage: String, min: Double, aggregation: String? = nil
    ) -> String {
        let aggregation = aggregation.map { "\"aggregation\": \"\($0)\", " } ?? ""
        return """
            {"id": "\(id)", "field": "\(field)", "stage": "\(stage)", \(aggregation)
             "condition": {"kind": "range", "min": \(min), "includeNull": false}}
            """
    }

    /// The marks the sheet gives on native DuckDB
    private func run(_ source: DataSource, _ sheet: Sheet) async throws -> [JSONValue] {
        let result = compile(sheet, source)
        let view = try #require(
            result.view, "compile failed: \(result.diagnostics.map(\.message))")
        return try await DuckDB.rows(of: try #require(view.sql))
    }

    private func sql(_ source: DataSource, _ sheet: Sheet) throws -> String {
        let result = compile(sheet, source)
        let view = try #require(
            result.view, "compile failed: \(result.diagnostics.map(\.message))")
        return try #require(view.sql)
    }

    /// Plain SQL on the orders view
    private func query(_ sql: String) async throws -> [JSONValue] {
        try await DuckDB.rows(of: sql)
    }

    /// The marks equal the rows plain SQL gives, which names its columns like the marks query
    private func expectSame(
        _ rows: [JSONValue], _ reference: String, sourceLocation: SourceLocation = #_sourceLocation
    ) async throws {
        let expected = try await query(reference)
        #expect(!expected.isEmpty, sourceLocation: sourceLocation)
        let difference = firstDifference(.array(rows), .array(expected), tolerance: 1e-6)
        #expect(difference == nil, "\(difference ?? "")", sourceLocation: sourceLocation)
    }

    private func numbers(_ rows: [JSONValue], _ key: String) -> [Double] {
        rows.compactMap { row in
            if case .number(let value)? = row[key] { return value }
            return nil
        }
    }

    private func expected(_ name: String) throws -> [JSONValue] {
        try #require(try Fixtures.json("expected/\(name).json")["result"]?.array)
    }

    private let customerSales = try! calc(
        "customer_sales", "Customer Sales", "{FIXED [Customer Name] : SUM([Sales])}")

    // MARK: fixtures/expected

    @Test func `fixed-lod-sales-per-customer: one total per customer`() async throws {
        let source = Self.source(customerSales)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "customer_sales", "min")],
            rows: [Self.dim("p1", "customer_name")])
        let rows = try await run(source, sheet)
        let reference = try expected("fixed-lod-sales-per-customer")
        #expect(rows.count == reference.count)
        for (row, want) in zip(rows, reference) {
            #expect(row["d0"] == want["customer_name"])
            guard case .number(let got)? = row["m0"],
                case .number(let wanted)? = want["customer_sales"]
            else {
                Issue.record("not numbers")
                continue
            }
            #expect(abs(got - wanted) <= 0.005)
        }
    }

    @Test func `fixed-lod-customer-cohort-by-year: YEAR of the first order as a dimension`()
        async throws
    {
        let firstOrder = try Self.calc(
            "first_order", "First Order", "{FIXED [Customer Name] : MIN([Order Date])}",
            dataType: "date", dimension: true, aggregation: "min")
        let sheet = try TestSheets.sheet(
            columns: [
                Self.measure("p2", "customer_name", "countd"), Self.measure("p3", "sales", "sum"),
            ],
            rows: [
                TestSheets.pill(
                    "p1", "first_order", date: TestSheets.part("year"), kind: "continuous")
            ])
        let rows = try await run(Self.source(firstOrder), sheet)
        let reference = try expected("fixed-lod-customer-cohort-by-year")
        #expect(rows.count == reference.count)
        for (row, want) in zip(rows, reference) {
            #expect(row["d0"].map(text) == want["cohort_year"].map(text))
            #expect(row["m0"] == want["countd_customers"])
            guard case .number(let got)? = row["m1"], case .number(let wanted)? = want["sum_sales"]
            else {
                Issue.record("not numbers")
                continue
            }
            #expect(abs(got - wanted) <= 0.005)
        }
    }

    private func text(_ value: JSONValue) -> String {
        switch value {
        case .string(let text): text.string
        case .number(let number): jsString(number)
        default: "\(value)"
        }
    }

    // MARK: order of operations (filters-analytics.md §2.2)

    @Test func `FIXED ignores a dimension filter, EXCLUDE does not`() async throws {
        let fixed = try Self.calc("region_sales", "Region Sales", "{FIXED [Region] : SUM([Sales])}")
        let exclude = try Self.calc(
            "region_sales_x", "Region Sales (x)", "{EXCLUDE [Category] : SUM([Sales])}")
        func marks(_ stage: String) async throws -> [JSONValue] {
            let sheet = try TestSheets.sheet(
                columns: [
                    Self.measure("p2", "region_sales", "min"),
                    Self.measure("p3", "region_sales_x", "sum"),
                ], rows: [Self.dim("p1", "region")],
                filters: [Self.listFilter("f1", "category", stage, ["Furniture"])])
            return try await run(Self.source(fixed, exclude), sheet)
        }
        let furniture =
            "SELECT region AS d0, SUM(sales) AS m1 FROM dsv_orders WHERE category = 'Furniture' GROUP BY 1 ORDER BY 1"

        let dimension = try await marks("dimension")
        let totals = try expected("sales-by-region").compactMap { $0["sum_sales"] }
        #expect(
            firstDifference(
                .array(dimension.compactMap { $0["m0"] }), .array(totals), tolerance: 0.005) == nil)
        let furnitureRows = try await query(furniture)
        #expect(
            firstDifference(
                .array(dimension.compactMap { $0["m1"] }),
                .array(furnitureRows.compactMap { $0["m1"] }), tolerance: 1e-6) == nil)

        // In context both only see Furniture
        let context = try await marks("context")
        #expect(
            firstDifference(
                .array(context.compactMap { $0["m0"] }),
                .array(furnitureRows.compactMap { $0["m1"] }), tolerance: 1e-6) == nil)
        #expect(
            firstDifference(
                .array(context.compactMap { $0["m1"] }),
                .array(furnitureRows.compactMap { $0["m1"] }), tolerance: 1e-6) == nil)
    }

    @Test func `a FIXED inside the context, filtered on at step 5 (architecture §6.1)`()
        async throws
    {
        let layer = """
            {"id": "l1", "markType": "auto", "encodings":
             {"color": \(Self.dim("p3", "region")), "label": [], "detail": [], "tooltip": []}}
            """
        let sheet = try TestSheets.sheet(
            columns: [
                TestSheets.pill(
                    "p1", "order_date", date: TestSheets.trunc("month"), kind: "continuous")
            ], rows: [Self.measure("p2", "sales", "sum")],
            filters: [
                Self.listFilter("f1", "segment", "context", ["Consumer"]),
                Self.rangeFilter("f2", "customer_sales", "dimension", min: 500),
                Self.listFilter("f3", "category", "dimension", ["Furniture", "Technology"]),
                Self.rangeFilter("f4", "sales", "measure", min: 100, aggregation: "sum"),
            ], layers: [layer])
        let rows = try await run(Self.source(customerSales), sheet)
        // Customer Sales isn't on a shelf: the filter alone puts it in the rows stage
        let marks = rows.map { row in
            [row["d0"].map(text) ?? "", row["d1"].map(text) ?? "", row["m0"].map(text) ?? ""]
        }
        #expect(
            marks == [
                ["2023-06-01", "West", "1798"], ["2023-07-01", "North", "145"],
                ["2024-01-01", "North", "1250"], ["2024-05-01", "West", "143.2"],
                ["2024-12-01", "West", "290"],
            ])
    }

    // MARK: LODs inside aggregates

    @Test func `AVG of a FIXED averages over the rows`() async throws {
        let average = try Self.calc(
            "avg_customer", "Avg Customer", "AVG({FIXED [Customer Name] : SUM([Sales])})",
            agg: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "avg_customer", "agg")],
            rows: [Self.dim("p1", "region")])
        try await expectSame(
            try await run(Self.source(average), sheet),
            """
            SELECT o.region AS d0, AVG(t.total) AS m0
            FROM dsv_orders AS o
            JOIN (SELECT customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS t
                USING (customer_name)
            GROUP BY o.region ORDER BY o.region
            """)
    }

    @Test func `AVG of an INCLUDE averages over the customers`() async throws {
        let average = try Self.calc(
            "avg_customer", "Avg Customer", "AVG({INCLUDE [Customer Name] : SUM([Sales])})",
            agg: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "avg_customer", "agg")],
            rows: [Self.dim("p1", "region")])
        // Customers with more order lines don't count more
        try await expectSame(
            try await run(Self.source(average), sheet),
            """
            SELECT region AS d0, AVG(total) AS m0
            FROM (SELECT region, customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2)
            GROUP BY region ORDER BY region
            """)
    }

    @Test func `SUM of a field over an EXCLUDE runs over the rows`() async throws {
        let share = try Self.calc("share", "Share", "[Sales] / {EXCLUDE [Category] : SUM([Sales])}")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p3", "share", "sum")],
            rows: [Self.dim("p1", "region"), Self.dim("p2", "category")])
        try await expectSame(
            try await run(Self.source(share), sheet),
            """
            SELECT o.region AS d0, o.category AS d1, SUM(o.sales / r.total) AS m0
            FROM dsv_orders AS o
            JOIN (SELECT region, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS r USING (region)
            GROUP BY 1, 2 ORDER BY 1, 2
            """)
    }

    @Test func `an INCLUDE works with no dimensions in the view`() async throws {
        let average = try Self.calc(
            "avg_region", "Avg Region", "AVG({INCLUDE [Region] : SUM([Sales])})", agg: true)
        let sheet = try TestSheets.sheet(columns: [Self.measure("p1", "avg_region", "agg")])
        let rows = try await run(Self.source(average), sheet)
        let totals = try expected("sales-by-region").compactMap { row -> Double? in
            if case .number(let value)? = row["sum_sales"] { return value }
            return nil
        }
        #expect(rows.count == 1)
        let mean = totals.reduce(0, +) / Double(totals.count)
        #expect(abs((numbers(rows, "m0").first ?? .nan) - mean) < 1e-4)
    }

    // MARK: nested LODs

    @Test func `a FIXED around an INCLUDE: the best customer per region`() async throws {
        let best = try Self.calc(
            "best", "Best Customer",
            "{FIXED [Region] : MAX({INCLUDE [Customer Name] : SUM([Sales])})}")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "best", "max")], rows: [Self.dim("p1", "region")])
        try await expectSame(
            try await run(Self.source(best), sheet),
            """
            SELECT region AS d0, MAX(total) AS m0
            FROM (SELECT region, customer_name, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2)
            GROUP BY region ORDER BY region
            """)
    }

    @Test func `an EXCLUDE inside an INCLUDE is relative to the INCLUDE`() async throws {
        let share = try Self.calc(
            "avg_share", "Avg Category Share",
            "AVG({INCLUDE [Category] : SUM([Sales]) / MIN({EXCLUDE [Category] : SUM([Sales])})})",
            agg: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "avg_share", "agg")], rows: [Self.dim("p1", "region")])
        try await expectSame(
            try await run(Self.source(share), sheet),
            """
            SELECT c.region AS d0, AVG(c.total / r.total) AS m0
            FROM (SELECT region, category, SUM(sales) AS total FROM dsv_orders GROUP BY 1, 2) AS c
            JOIN (SELECT region, SUM(sales) AS total FROM dsv_orders GROUP BY 1) AS r USING (region)
            GROUP BY 1 ORDER BY 1
            """)
    }

    @Test func `a FIXED as the dimension of a FIXED: customers by how many categories`()
        async throws
    {
        let breadth = "{FIXED [Customer Name] : COUNTD([Category])}"
        let cohort = try Self.calc(
            "cohort_size", "Cohort Size", "{FIXED \(breadth) : COUNTD([Customer Name])}",
            dataType: "integer")
        let categories = try Self.calc(
            "categories", "Categories", breadth, dataType: "integer", dimension: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "cohort_size", "min")],
            rows: [Self.dim("p1", "categories")])
        let rows = try await run(Self.source(cohort, categories), sheet)
        #expect(rows.count > 1)
        try await expectSame(
            rows,
            """
            SELECT categories AS d0, COUNT(*) AS m0
            FROM (SELECT customer_name, COUNT(DISTINCT category) AS categories FROM dsv_orders GROUP BY 1)
            GROUP BY 1 ORDER BY 1
            """)
    }

    // MARK: what an LOD groups by

    @Test func `a FIXED by a bin computes the bin first`() async throws {
        let count = try Self.calc(
            "bin_lines", "Bin Lines", "{FIXED [Sales (bin)] : COUNT([Order ID])}",
            dataType: "integer")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "bin_lines", "min")],
            rows: [Self.dim("p1", "sales_bin")])
        let source = Self.source(
            count, try Self.bin("sales_bin", "Sales (bin)", of: "sales", size: 100))
        try await expectSame(
            try await run(source, sheet),
            """
            SELECT FLOOR(sales / 100) * 100 AS d0, COUNT(order_id) AS m0
            FROM dsv_orders GROUP BY 1 ORDER BY 1 NULLS LAST
            """)
    }

    @Test func `a FIXED by a row-level calc computes the calc first`() async throws {
        let size = try Self.calc(
            "size", "Size", "IF [Sales] > 200 THEN 'big' ELSE 'small' END", dataType: "string",
            dimension: true)
        let total = try Self.calc("size_total", "Size Total", "{FIXED [Size] : SUM([Sales])}")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "size_total", "min")], rows: [Self.dim("p1", "size")])
        try await expectSame(
            try await run(Self.source(size, total), sheet),
            """
            SELECT CASE WHEN sales > 200 THEN 'big' ELSE 'small' END AS d0, SUM(sales) AS m0
            FROM dsv_orders GROUP BY 1 ORDER BY 1
            """)
    }

    // MARK: date dims

    @Test(
        arguments: [
            ("YEAR([Order Date])", TestSheets.part("year")),
            ("DATEPART('year', [Order Date])", TestSheets.part("year")),
            ("MONTH([Order Date])", TestSheets.part("month")),
            ("DATETRUNC('month', [Order Date])", TestSheets.trunc("month")),
            ("[Order Date]", TestSheets.part("year")),
        ])
    func `EXCLUDE drops the matching date pill from the view`(dimension: String, date: String)
        async throws
    {
        let total = try Self.calc(
            "total", "Total", "AVG({EXCLUDE \(dimension) : SUM([Sales])})", agg: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "total", "agg")],
            rows: [TestSheets.pill("p1", "order_date", date: date)])
        let rows = try await run(Self.source(total), sheet)
        let everything = try await query("SELECT SUM(sales) AS total FROM dsv_orders")
        let wanted = try #require(numbers(everything, "total").first)
        #expect(rows.count > 1)
        for value in numbers(rows, "m0") { #expect(abs(value - wanted) < 0.005) }
    }

    @Test func `EXCLUDE YEAR keeps a month pill`() async throws {
        let total = try Self.calc(
            "total", "Total", "AVG({EXCLUDE YEAR([Order Date]) : SUM([Sales])})", agg: true)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "total", "agg"), Self.measure("p3", "sales", "sum")],
            rows: [TestSheets.pill("p1", "order_date", date: TestSheets.part("month"))])
        let rows = try await run(Self.source(total), sheet)
        #expect(!rows.isEmpty)
        #expect(numbers(rows, "m0") == numbers(rows, "m1"))
    }

    // MARK: nulls

    @Test func `a null dimension value is its own group in a FIXED`() async throws {
        let lines = try Self.calc(
            "city_lines", "City Lines", "{FIXED [City] : COUNT([Order ID])}", dataType: "integer")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "city_lines", "min")], rows: [Self.dim("p1", "city")])
        let rows = try await run(Self.source(lines), sheet)
        #expect(rows.last?["d0"] == .null)
        try await expectSame(
            rows,
            """
            SELECT city AS d0, COUNT(order_id) AS m0 FROM dsv_orders
            GROUP BY city ORDER BY city NULLS LAST
            """)
    }

    @Test func `a null dimension value is its own group in an EXCLUDE`() async throws {
        let bySegment = try Self.calc(
            "segment_sales", "Segment Sales", "{EXCLUDE [Region] : SUM([Sales])}")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p3", "segment_sales", "sum")],
            rows: [Self.dim("p1", "segment"), Self.dim("p2", "region")])
        let rows = try await run(Self.source(bySegment), sheet)
        #expect(rows.contains { $0["d0"] == .null })
        let totals = try await query(
            "SELECT segment AS d0, SUM(sales) AS total FROM dsv_orders GROUP BY segment")
        for row in rows {
            let total = totals.first { $0["d0"] == row["d0"] }?["total"]
            guard case .number(let got)? = row["m0"], case .number(let want)? = total else {
                Issue.record("no total for \(String(describing: row["d0"]))")
                continue
            }
            #expect(abs(got - want) < 1e-6)
        }
    }

    // MARK: next to other filters and sorts

    @Test func `a measure filter still runs on the marks with a view LOD in the query`()
        async throws
    {
        let view = try Self.calc(
            "region_view", "Region (view)", "{EXCLUDE [Category] : SUM([Sales])}")
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "region_view", "sum")], rows: [Self.dim("p1", "region")],
            filters: [Self.rangeFilter("f1", "sales", "measure", min: 3000, aggregation: "sum")])
        let rows = try await run(Self.source(view), sheet)
        let reference = try expected("sales-by-region").filter {
            if case .number(let value)? = $0["sum_sales"] { return value >= 3000 }
            return false
        }
        #expect(rows.count == reference.count)
        for (row, want) in zip(rows, reference) {
            #expect(row["d0"] == want["region"])
            #expect(
                firstDifference(
                    row["m0"] ?? .null, want["sum_sales"] ?? .null, tolerance: 0.005) == nil)
        }
    }

    @Test func `a header sorted by a field keeps working`() async throws {
        let view = try Self.calc(
            "region_view", "Region (view)", "{EXCLUDE [Category] : SUM([Sales])}")
        let sort = """
            "sort": {"by": "field", "field": "sales", "aggregation": "sum", "direction": "desc"}
            """
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "region_view", "sum")],
            rows: [Self.dim("p1", "region", extra: sort)])
        let rows = try await run(Self.source(view), sheet)
        let totals = try expected("sales-by-region")
        for row in rows {
            let want = totals.first { $0["region"] == row["d0"] }?["sum_sales"]
            #expect(firstDifference(row["m0"] ?? .null, want ?? .null, tolerance: 0.005) == nil)
        }
    }

    // MARK: where each LOD lands in the CTE chain (plan.test.ts)

    private static let planSource = Self.source(
        try! calc("fixed", "Region Total", "{FIXED [Region] : SUM([Sales])}"),
        try! calc("fixed_again", "Region Share", "[Sales] / {FIXED [Region] : SUM([Sales])}"),
        try! calc("grand", "Grand Total", "{SUM([Sales])}"),
        try! calc("include", "Per Category", "{INCLUDE [Category] : SUM([Sales])}"),
        try! calc(
            "avg_include", "Avg Per Category", "AVG({INCLUDE [Category] : SUM([Sales])})",
            agg: true))

    /// The CTE names of a query, in order
    private func ctes(_ sql: String) -> [String] {
        sql.split(separator: "\n").compactMap { line in
            line.hasSuffix(" AS (") && !line.hasPrefix(" ") ? String(line.dropLast(5)) : nil
        }
    }

    private func errors(_ sheet: Sheet, _ source: DataSource = planSource) -> [String] {
        compile(sheet, source).diagnostics.filter { $0.severity == .error }.map {
            "\($0.path): \($0.message)"
        }
    }

    @Test func `FIXED is a CTE over ctx, joined into the rows stage null-safely`() throws {
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "fixed", "sum")], rows: [Self.dim("p1", "category")],
            filters: [Self.listFilter("f1", "region", "context", ["West"])])
        let text = try sql(Self.planSource, sheet)
        let lod = try #require(ctes(text).first { $0.hasPrefix("lod_") })
        #expect(ctes(text) == ["ctx", lod, "rows", "marks"])
        #expect(text.contains("FROM ctx\n    GROUP BY ALL"))
        #expect(text.contains("LEFT JOIN \(lod) ON \"region\" IS NOT DISTINCT FROM \(lod)."))
    }

    @Test func `a FIXED is computed once, however many calcs read it`() throws {
        let sheet = try TestSheets.sheet(
            columns: [
                Self.measure("p2", "fixed", "sum"), Self.measure("p3", "fixed_again", "sum"),
            ],
            rows: [Self.dim("p1", "category")])
        let text = try sql(Self.planSource, sheet)
        #expect(ctes(text).filter { $0.hasPrefix("lod_") }.count == 1)
    }

    @Test func `a FIXED without dims is one row, cross joined`() throws {
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "grand", "min")], rows: [Self.dim("p1", "region")])
        let text = try sql(Self.planSource, sheet)
        #expect(text.contains("CROSS JOIN lod_"))
        #expect(text.contains("FROM \"dsv_orders\"\n)"))
    }

    @Test func `INCLUDE and EXCLUDE are CTEs over dimf, looked up per mark`() throws {
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "avg_include", "agg")], rows: [Self.dim("p1", "region")],
            filters: [Self.listFilter("f1", "category", "dimension", ["Technology"])])
        let text = try sql(Self.planSource, sheet)
        #expect(ctes(text) == ["dimf", "lod_include_1", "lod_agg_2", "lod_mark_3", "marks"])
        #expect(
            text.contains(
                "lod_include_1 AS (\n    SELECT \"region\" AS \"$k0\", \"category\" AS \"$k1\", SUM(\"sales\") AS \"$value\"\n    FROM dimf"
            ))
        #expect(
            text.contains(
                "(SELECT lod_mark_3.\"$value\" FROM lod_mark_3 WHERE lod_mark_3.\"$k0\" IS NOT DISTINCT FROM \"region\") AS \"m0\""
            ))
    }

    // MARK: where the order of operations rules an LOD out

    private let range = """
        {"kind": "range", "min": 0, "includeNull": false}
        """

    @Test func `context and data source filters run before FIXED`() throws {
        let view = (rows: [Self.dim("p1", "region")], columns: [Self.measure("p2", "sales", "sum")])
        let context = try TestSheets.sheet(
            columns: view.columns, rows: view.rows,
            filters: [
                "{\"id\": \"f1\", \"field\": \"fixed\", \"stage\": \"context\", \"condition\": \(range)}"
            ])
        #expect(
            errors(context) == [
                "filters[0]: FIXED level of detail expressions run after context and data source filters, so a context filter can't use one"
            ])

        var filtered = Self.planSource
        filtered.dataSourceFilters = [
            SourceFilter(
                id: "f1", field: "fixed_again",
                condition: .range(RangeCondition(min: .number(0), includeNull: false)))
        ]
        let plain = try TestSheets.sheet(columns: view.columns, rows: view.rows)
        #expect(
            errors(plain, filtered).contains {
                $0.hasSuffix(
                    "FIXED level of detail expressions run after context and data source filters")
            })
    }

    @Test func `dimension filters run before INCLUDE and EXCLUDE`() throws {
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "sales", "sum")], rows: [Self.dim("p1", "region")],
            filters: [
                "{\"id\": \"f1\", \"field\": \"include\", \"stage\": \"dimension\", \"condition\": \(range)}"
            ])
        #expect(
            errors(sheet) == [
                "filters[0]: INCLUDE and EXCLUDE run after dimension filters, so a dimension filter can't use one"
            ])
    }

    @Test func `Top N and condition filters can't read an LOD yet`() throws {
        let top = """
            {"kind": "topN", "direction": "top", "n": 1, "by": "fixed", "aggregation": "sum"}
            """
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "sales", "sum")], rows: [Self.dim("p1", "region")],
            filters: [
                "{\"id\": \"f1\", \"field\": \"region\", \"stage\": \"dimension\", \"condition\": \(top)}"
            ])
        #expect(
            errors(sheet).contains(
                "filters[0]: Top N and condition filters can't use level of detail expressions yet")
        )
    }

    @Test func `a dimension filter on a FIXED result is fine`() throws {
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "sales", "sum")], rows: [Self.dim("p1", "region")],
            filters: [
                "{\"id\": \"f1\", \"field\": \"fixed\", \"stage\": \"dimension\", \"condition\": \(range)}"
            ])
        #expect(errors(sheet) == [])
    }

    @Test func `measure filters and sorts on INCLUDE or EXCLUDE results are errors`() throws {
        let filter =
            "{\"id\": \"f1\", \"field\": \"include\", \"stage\": \"measure\", \"aggregation\": \"sum\", \"condition\": \(range)}"
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "sales", "sum")], rows: [Self.dim("p1", "region")],
            filters: [filter])
        #expect(
            errors(sheet).contains(
                "filters[0]: Filters on INCLUDE or EXCLUDE results aren't supported yet"))

        let sort = """
            "sort": {"by": "field", "field": "include", "aggregation": "sum", "direction": "asc"}
            """
        let sorted = try TestSheets.sheet(
            columns: [Self.measure("p2", "sales", "sum")],
            rows: [Self.dim("p1", "region", extra: sort)])
        #expect(
            errors(sorted).contains {
                $0.hasSuffix("Sorting by INCLUDE or EXCLUDE results isn't supported yet")
            })
    }

    @Test func `INCLUDE and EXCLUDE results are measures, aggregated in the view`() throws {
        let asDimension = try TestSheets.sheet(
            rows: [Self.dim("p1", "include", extra: "\"role\": \"dimension\"")])
        #expect(
            errors(asDimension) == [
                "rows[0]: \"Per Category\": INCLUDE and EXCLUDE results are measures. Aggregate it, like SUM."
            ])
        let disaggregated = try TestSheets.sheet(
            columns: [Self.dim("p2", "include")], rows: [Self.dim("p1", "region")],
            aggregate: false)
        #expect(
            compile(disaggregated, Self.planSource).diagnostics.map { "\($0.path): \($0.message)" }
                == [
                    "columns[0]: \"Per Category\": INCLUDE and EXCLUDE need aggregated measures (Analysis → Aggregate)."
                ])
    }

    @Test func `text that looks like an LOD column is just text`() throws {
        let lookalike = try Self.calc(
            "text", "Text", "IF [Category] = '\"$lod_0000000000000000\"' THEN 1 ELSE 0 END",
            dataType: "integer", dimension: true)
        var source = Self.planSource
        source.fields.append(lookalike)
        let sheet = try TestSheets.sheet(
            columns: [Self.measure("p2", "fixed", "min")], rows: [Self.dim("p1", "text")])
        #expect(errors(sheet, source) == [])
    }
}
