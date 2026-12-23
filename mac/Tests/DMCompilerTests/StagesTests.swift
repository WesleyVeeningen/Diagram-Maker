import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// The CTE chain `source → dsf → ctx → step 4 → rows → dimf → step 6 → marks`, its empty stages
/// and the hook each stage has
@Suite struct StagesTests {
    private func stages(_ configure: (inout QueryStages) -> Void) -> QueryStages {
        var stages = QueryStages(source: "dsv_orders")
        stages.marks.select = ["\"region\" AS \"d0\""]
        configure(&stages)
        return stages
    }

    // MARK: empty stages are left out

    @Test func `a stage with nothing in it is left out of the SQL`() {
        let sql = renderSql(stages { _ in })
        #expect(
            sql
                == "WITH\nmarks AS (\n    SELECT \"region\" AS \"d0\"\n    FROM \"dsv_orders\"\n    GROUP BY ALL\n)\nSELECT * FROM marks"
        )
        for name in ["dsf", "ctx", "rows", "dimf", "marks_base"] {
            #expect(!sql.contains("\(name) AS"), "\(name) should not be in the SQL")
        }
    }

    @Test func `every stage that is in use is in the SQL, in chain order`() {
        let sql = renderSql(
            stages {
                $0.dataSourceFilters = ["a"]
                $0.contextFilters = ["b"]
                $0.fixed = [Cte(name: "lod_fixed_1", sql: "SELECT 1")]
                $0.rowColumns = ["1 AS \"c\""]
                $0.dimensionFilters = ["d"]
                $0.viewLod = [Cte(name: "lod_view_1", sql: "SELECT 2")]
                $0.viewLodColumns = ["x"]
                $0.viewLodJoins = ["LEFT JOIN lod_view_1 ON TRUE"]
                $0.marks.having = ["h"]
            })
        let order = [
            "dsf AS", "ctx AS", "lod_fixed_1 AS", "rows AS", "dimf AS", "lod_view_1 AS",
            "marks_base AS", "marks AS",
        ]
        let positions = order.map { sql.range(of: $0)?.lowerBound }
        #expect(positions.allSatisfy { $0 != nil })
        #expect(positions.compactMap { $0 } == positions.compactMap { $0 }.sorted())
    }

    @Test func `each stage reads from the closest stage before it that is in use`() {
        let source = "\"dsv_orders\""
        var stages = QueryStages(source: "dsv_orders")
        #expect(relationBefore(stages, .fixed) == source)
        #expect(relationBefore(stages, .marks) == source)

        stages.contextFilters = ["x"]
        #expect(relationBefore(stages, .ctx) == source)
        #expect(relationBefore(stages, .fixed) == "ctx")
        #expect(relationBefore(stages, .marks) == "ctx")

        stages.dataSourceFilters = ["y"]
        #expect(relationBefore(stages, .ctx) == "dsf")
        stages.rowColumns = ["z"]
        #expect(relationBefore(stages, .rows) == "ctx")
        #expect(relationBefore(stages, .dimf) == "rows")
        stages.dimensionFilters = ["w"]
        #expect(relationBefore(stages, .viewLod) == "dimf")
        #expect(relationBefore(stages, .marks) == "dimf")
    }

    @Test func `filters are anded and wrapped, the marks group by all, order by comes last`() {
        let sql = renderSql(
            stages {
                $0.dataSourceFilters = ["a > 1", "b < 2"]
                $0.orderBy = ["\"d0\" ASC NULLS LAST"]
            })
        #expect(
            normalizedSQL(sql).contains("SELECT * FROM \"dsv_orders\" WHERE (a > 1) AND (b < 2)"))
        #expect(sql.hasSuffix("SELECT * FROM marks\nORDER BY \"d0\" ASC NULLS LAST"))
    }

    @Test func `measure filters move after the join when a view LOD is in the query`() {
        let sql = renderSql(
            stages {
                $0.marks.having = ["m > 1"]
                $0.viewLodColumns = ["x"]
                $0.viewLodJoins = ["LEFT JOIN v ON TRUE"]
            })
        #expect(sql.contains("marks_base AS ("))
        #expect(sql.contains("FROM marks_base\n    LEFT JOIN v ON TRUE\n    WHERE (m > 1)"))
        #expect(!sql.contains("HAVING"))
        let plain = renderSql(stages { $0.marks.having = ["m > 1"] })
        #expect(plain.contains("HAVING (m > 1)"))
    }

    @Test func `disaggregated marks have no GROUP BY`() {
        let sql = renderSql(stages { $0.marks.groupBy = false })
        #expect(!sql.contains("GROUP BY"))
    }

    // MARK: one hook per stage

    @Test func `the chain has one hook per stage, in order`() {
        #expect(
            stageExtensions.map(\.name) == [
                "addDataSourceFilters", "addSheetFilters", "addFixedStage", "addRowCalcs",
                "addViewLod", "addSorts", "addTableCalcs", "addTotals", "addTableCalcFilters",
                "addSetCtes",
            ])
    }

    // MARK: a stage that isn't built reports what it needs

    private func messages(_ sheet: Sheet, _ dataSource: DataSource = TestSheets.orders) -> [String]
    {
        compile(sheet, dataSource).diagnostics.map(\.message)
    }

    @Test func `data source filters become the dsf stage`() throws {
        var dataSource = TestSheets.orders
        let filters = try #require(
            try Fixtures.json("golden/compile/oop-2-7-data-source-filter.json")["input"]?[
                "dataSource"]?["dataSourceFilters"]?.array)
        dataSource.dataSourceFilters = try filters.map { try SourceFilter(json: $0) }
        let view = try #require(
            compile(try TestSheets.sheet(rows: [TestSheets.pill("p1", "region")]), dataSource).view)
        #expect(try #require(view.sql).contains("dsf AS ("))
    }

    @Test func `an aggregate formula filter is a HAVING on the marks`() throws {
        let golden = try CompileCase(name: "oop-2-5-measure-filter-before-totals")
        let result = compile(golden.sheet, golden.dataSource, options: golden.options)
        #expect(result.diagnostics.isEmpty)
        #expect(try #require(result.view?.sql).contains("HAVING ((SUM(\"profit\") > 0))"))
    }

    @Test func `a formula filter that is not a condition reports why`() throws {
        let golden = try CompileCase(name: "oop-2-5-measure-filter-before-totals")
        var sheet = golden.sheet
        sheet.filters[0].condition = .formula(FormulaCondition(formula: "SUM([Profit])"))
        let result = compile(sheet, golden.dataSource, options: golden.options)
        #expect(result.view == nil)
        #expect(
            result.diagnostics.first?.message == "A filter formula must be true or false")
        #expect(result.diagnostics.first?.path == path("filters", 0))
    }

    @Test func `table calcs report that they are not supported yet`() throws {
        let golden = try CompileCase(name: "view-running-total")
        let result = compile(golden.sheet, golden.dataSource, options: golden.options)
        #expect(result.view == nil)
        #expect(
            result.diagnostics.map(\.message).contains("Table calculations are not supported yet"))
    }

    @Test func `a group or set on a missing field reports where it is read`() throws {
        for (name, message) in [
            ("view-group", "Group \"Region (group)\" points at a missing field"),
            ("view-set", "Set \"Top customers\": field \"gone\" doesn't exist"),
        ] {
            let golden = try CompileCase(name: name)
            var dataSource = golden.dataSource
            for index in dataSource.fields.indices {
                switch dataSource.fields[index] {
                case .group(var group):
                    group.of = "gone"
                    dataSource.fields[index] = .group(group)
                case .set(var set):
                    set.of = "gone"
                    dataSource.fields[index] = .set(set)
                default: break
                }
            }
            let result = compile(golden.sheet, dataSource, options: golden.options)
            #expect(result.view == nil, "\(name)")
            let first = try #require(result.diagnostics.first)
            #expect(first.message == message, "\(name): \(first.message)")
            #expect(first.path == path("rows", 0) || first.path == path("columns", 0))
        }
    }

    @Test func `sorting by a field builds a CTE and a value column`() throws {
        let golden = try CompileCase(name: "view-sorted-by-field")
        let view = try #require(
            compile(golden.sheet, golden.dataSource, options: golden.options).view)
        let sql = try #require(view.sql)
        #expect(sql.contains("sort_0 AS ("))
        #expect(sql.contains("AS \"s0\""))
    }

    @Test func `grand totals add a totals step and leave the marks query alone`() throws {
        let totals = """
            {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
            """
        let plain = try TestSheets.view(
            try TestSheets.sheet(rows: [TestSheets.pill("p1", "region")]))
        // A subtotal on the innermost (only) level would repeat every mark, so only the grand
        // total is planned
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region", extra: "\"subtotals\": true")], totals: totals)
        let view = try TestSheets.view(sheet)
        #expect(view.diagnostics.isEmpty)
        #expect(view.sql == plain.sql)
        let step = try #require(view.plan.totals)
        #expect(step.dims == ["d0"])
        #expect(step.rowLevels == [0])
        #expect(step.colLevels.isEmpty)
        #expect(step.sql?.hasSuffix("SELECT * FROM dm_totals") == true)
    }

    @Test func `totals using Sum aggregate the marks, so they need no query`() throws {
        let totals = """
            {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "sum"}
            """
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "region"), TestSheets.pill("p2", "sales", aggregation: "sum"),
            ],
            totals: totals)
        let step = try #require(try TestSheets.view(sheet).plan.totals)
        #expect(step.sql == nil)
        #expect(step.rowLevels == [0])
    }

    @Test func `disaggregated measures can't be totalled`() throws {
        let totals = """
            {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region"), TestSheets.pill("p2", "sales")],
            aggregate: false, totals: totals)
        let view = try TestSheets.view(sheet)
        #expect(view.plan.totals == nil)
        #expect(view.diagnostics.map(\.message) == ["Totals need aggregated measures"])
    }

    @Test func `a field sort that points at nothing is an error at the pill`() throws {
        let sort = """
            "sort": {"by": "field", "field": "gone", "aggregation": "sum", "direction": "desc"}
            """
        let sheet = try TestSheets.sheet(rows: [TestSheets.pill("p1", "region", extra: sort)])
        let result = TestSheets.compiled(sheet)
        #expect(result.diagnostics.first?.message == "Sort field \"gone\" doesn't exist")
        #expect(result.diagnostics.first?.path == path("rows", 0, "sort"))
    }

    // MARK: ORDER BY

    @Test func `headers sort pages, rows, then columns, and the other dimensions after`() throws {
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "category")],
            rows: [
                TestSheets.pill(
                    "p2", "region",
                    extra: "\"sort\": {\"by\": \"alphabetic\", \"direction\": \"desc\"}")
            ],
            pages: [TestSheets.pill("p3", "segment")])
        let sql = try #require(try TestSheets.view(sheet).sql)
        #expect(
            sql.hasSuffix(
                "ORDER BY \"d2\" ASC NULLS LAST, \"d1\" DESC NULLS LAST, \"d0\" ASC NULLS LAST"))
    }

    @Test func `a manual sort lists its members first and the rest after`() throws {
        let sort = "\"sort\": {\"by\": \"manual\", \"values\": [\"West\", null, \"East\"]}"
        let sheet = try TestSheets.sheet(rows: [TestSheets.pill("p1", "region", extra: sort)])
        let sql = try #require(try TestSheets.view(sheet).sql)
        #expect(
            sql.contains(
                "ORDER BY CASE WHEN \"d0\" IS NOT DISTINCT FROM 'West' THEN 0 WHEN \"d0\" IS NOT DISTINCT FROM NULL THEN 1 WHEN \"d0\" IS NOT DISTINCT FROM 'East' THEN 2 ELSE 3 END ASC, \"d0\" ASC NULLS LAST"
            ))
    }
}
