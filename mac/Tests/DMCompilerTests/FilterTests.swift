import DMCore
import DMQuery
import DMSpec
import Testing

@testable import DMCompiler

/// Filters, relative dates, step 9 masks, sorting by a field and filter card domains, on top of
/// the goldens (which cover the order of operations itself)
@Suite struct FilterTests {
    private func filter(_ stage: String, _ field: String, _ condition: String, extra: String = "")
        -> String
    {
        "{\"id\": \"f1\", \"field\": \"\(field)\", \"stage\": \"\(stage)\", "
            + "\(extra)\"condition\": \(condition)}"
    }

    private func rows(of view: CompiledView) async throws -> [JSONValue] {
        try await DuckDB.rows(of: try #require(view.sql))
    }

    // MARK: the filtered reference answers

    @Test func `Top 5 products by sales reproduces the reference answer`() async throws {
        let expected = try #require(
            try Fixtures.json("expected/top-5-products-by-sales.json")["result"]?.array)
        let sort = """
            "sort": {"by": "field", "field": "sales", "aggregation": "sum", "direction": "desc"}
            """
        let top = """
            {"kind": "topN", "direction": "top", "n": 5, "by": "sales", "aggregation": "sum"}
            """
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "product", extra: sort),
                TestSheets.pill("p2", "sales", aggregation: "sum"),
            ], filters: [filter("dimension", "product", top)])
        let native = try await rows(of: try TestSheets.view(sheet))

        #expect(native.count == expected.count)
        for (row, want) in zip(native, expected) {
            guard case .object(let got) = row, case .object(let wanted) = want else {
                Issue.record("a row is not an object")
                continue
            }
            #expect(got["d0"] == wanted["product"])
            guard case .number(let sales)? = got["m0"],
                case .number(let reference)? = wanted["sum_sales"]
            else {
                Issue.record("sales is not a number")
                continue
            }
            #expect(abs(sales - reference) <= 0.005)
        }
    }

    @Test func `a row level filter keeps the rows that pass it`() async throws {
        // profit below zero: null and zero profit do not pass
        let negative = """
            {"kind": "range", "max": -0.000001, "includeNull": false}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "order_id"), TestSheets.pill("p2", "profit")],
            filters: [filter("dimension", "profit", negative)], aggregate: false)
        let native = try await rows(of: try TestSheets.view(sheet))
        let expected = try #require(
            try Fixtures.json("expected/negative-profit-lines.json")["result"]?.array)
        #expect(native.count == expected.count)
    }

    // MARK: relative dates

    private func range(
        _ unit: DateTrunc, _ mode: RelativeDateMode, _ n: Int = 1, now: String = "2024-03-06",
        weekStart: WeekStart = .sunday
    ) throws -> [String] {
        let anchor = try #require(Moment(iso: now))
        let found = relativeDateRange(
            unit: unit, mode: mode, n: n, anchor: anchor, weekStart: weekStart)
        return [found.start.iso(withTime: false), found.end.iso(withTime: false)]
    }

    @Test func `relative dates become two fixed bounds`() throws {
        #expect(try range(.month, .previous) == ["2024-02-01", "2024-03-01"])
        #expect(try range(.month, .this) == ["2024-03-01", "2024-04-01"])
        #expect(try range(.month, .next) == ["2024-04-01", "2024-05-01"])
        #expect(try range(.month, .lastN, 3) == ["2024-01-01", "2024-04-01"])
        #expect(try range(.year, .nextN, 2) == ["2024-01-01", "2026-01-01"])
        #expect(try range(.quarter, .this) == ["2024-01-01", "2024-04-01"])
        #expect(try range(.day, .toDate) == ["2024-03-06", "2024-03-07"])
        #expect(try range(.year, .toDate) == ["2024-01-01", "2024-03-07"])
    }

    @Test func `weeks start on the data source's first day`() throws {
        // 2024-03-06 is a Wednesday
        #expect(try range(.week, .this, weekStart: .sunday) == ["2024-03-03", "2024-03-10"])
        #expect(try range(.week, .this, weekStart: .monday) == ["2024-03-04", "2024-03-11"])
    }

    @Test func `sub-day units keep the time`() throws {
        let anchor = try #require(Moment(iso: "2024-03-06T13:45:10"))
        let found = relativeDateRange(
            unit: .hour, mode: .this, n: 1, anchor: anchor, weekStart: .sunday)
        #expect(found.start.iso(withTime: true) == "2024-03-06T13:00:00")
        #expect(found.end.iso(withTime: true) == "2024-03-06T14:00:00")
        #expect(Moment(iso: "2024-02-30") == nil)
    }

    @Test func `a relative date needs now`() throws {
        let relative = """
            {"kind": "relativeDate", "unit": "month", "mode": "this", "includeNull": false}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")],
            filters: [filter("dimension", "order_date", relative)])
        let result = TestSheets.compiled(sheet)
        #expect(result.view == nil)
        #expect(result.diagnostics.first?.message.contains("CompileOptions.now") == true)
        #expect(TestSheets.compiled(sheet, options: CompileOptions(now: "2024-03-06")).view != nil)
    }

    // MARK: conditions

    @Test func `a wildcard matches its characters as themselves`() throws {
        let wildcard = """
            {"kind": "wildcard", "mode": "contains", "pattern": "50%_", "exclude": false}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")],
            filters: [filter("dimension", "product", wildcard)])
        let sql = try #require(try TestSheets.view(sheet).sql)
        #expect(sql.contains("ILIKE '%50\\%\\_%' ESCAPE '\\'"))
    }

    @Test func `a measure filter becomes HAVING, or a row filter when aggregation is off`() throws {
        let range = "{\"kind\": \"range\", \"min\": 100, \"includeNull\": false}"
        let measure = filter("measure", "sales", range, extra: "\"aggregation\": \"sum\", ")
        let grouped = try TestSheets.view(
            try TestSheets.sheet(rows: [TestSheets.pill("p1", "region")], filters: [measure]))
        #expect(try #require(grouped.sql).contains("HAVING (SUM(\"sales\") >= 100)"))

        let flat = try TestSheets.view(
            try TestSheets.sheet(
                rows: [TestSheets.pill("p1", "region")], filters: [measure], aggregate: false))
        #expect(try #require(flat.sql).contains("dimf AS ("))
    }

    @Test func `a context filter comes before Top N`() throws {
        let top = """
            {"kind": "topN", "direction": "top", "n": 2, "by": "sales", "aggregation": "sum"}
            """
        let west = "{\"kind\": \"list\", \"values\": [\"West\"], \"exclude\": false}"
        var context = filter("context", "region", west)
        context = context.replacingOccurrences(of: "\"f1\"", with: "\"f2\"")
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "product")],
            filters: [filter("dimension", "product", top), context])
        let sql = try #require(try TestSheets.view(sheet).sql)
        let ctx = try #require(sql.range(of: "ctx AS ("))
        let member = try #require(sql.range(of: "filter_0 AS ("))
        #expect(ctx.lowerBound < member.lowerBound)
    }

    @Test func `a bad literal is a diagnostic, not a crash`() throws {
        let bad = "{\"kind\": \"range\", \"min\": \"next week\", \"includeNull\": false}"
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")],
            filters: [filter("dimension", "order_date", bad)])
        let result = TestSheets.compiled(sheet)
        #expect(result.view == nil)
        #expect(result.diagnostics.first?.path == path("filters", 0))
    }

    @Test func `Top N needs a whole number`() throws {
        let top = """
            {"kind": "topN", "direction": "top", "n": {"parameter": "n"}, "by": "sales", "aggregation": "sum"}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "product")], filters: [filter("dimension", "product", top)]
        )
        let parameter = Parameter(
            id: "n", name: "n", dataType: .float, value: .number(2.5), allowed: .all)
        let result = TestSheets.compiled(sheet, options: CompileOptions(parameters: [parameter]))
        #expect(result.diagnostics.first?.message == "Top N needs a whole number, not \"2.5\"")
    }

    // MARK: step 9

    @Test func `marks that fail a table calc filter are hidden`() {
        #expect(passes(.string("a"), .list(values: [.string("a")], exclude: false)))
        #expect(!passes(.string("a"), .list(values: [.string("a")], exclude: true)))
        let range = MarkTest.range(
            min: .number(1), max: .number(3), before: nil, includeNull: false)
        #expect(passes(.number(1), range) && passes(.number(3), range))
        #expect(!passes(.number(3.5), range) && !passes(.null, range))
        let dates = MarkTest.range(
            min: .text("2024-03-01"), max: nil, before: "2024-04-01", includeNull: true)
        #expect(passes(.string("2024-03-31"), dates) && !passes(.string("2024-04-01"), dates))
        #expect(passes(.null, dates))
        let wild = MarkTest.wildcard(mode: .startsWith, pattern: JSString("DE"), exclude: false)
        #expect(passes(.string("desk"), wild) && !passes(.null, wild))
        #expect(passes(.null, .special(keep: .null)) && !passes(.null, .special(keep: .nonNull)))
    }

    // MARK: sorting by a field

    @Test func `a nested sort keys on the outer headers too`() throws {
        let sort = """
            "sort": {"by": "nested", "field": "sales", "aggregation": "sum", "direction": "desc"}
            """
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "region"),
                TestSheets.pill("p2", "category", extra: sort),
                TestSheets.pill("p3", "sales", aggregation: "sum"),
            ])
        let view = try TestSheets.view(sheet)
        let sql = try #require(view.sql)
        #expect(sql.contains("AS \"$key0\", "))
        #expect(sql.contains("AS \"$key1\""))
        #expect(view.paneLayout.rows.headers[1].sortNested == true)
    }

    // MARK: extract filters and filter card domains

    private func engine() async throws -> DuckDBEngine {
        try DuckDBEngine()
    }

    @Test func `extract filter predicates load only the rows that pass`() async throws {
        var dataSource = TestSheets.orders
        dataSource.extractFilters = [
            SourceFilter(
                id: "e1", field: "region",
                condition: .list(ListCondition(values: [.string("West")], exclude: false)))
        ]
        let extract = extractFilterPredicates(dataSource)
        #expect(extract.diagnostics.isEmpty)
        let clause = try #require(whereClause(extract.predicates))

        let engine = try await engine()
        _ = try await engine.loadDataSource(
            .url(Fixtures.url("orders.csv")),
            options: LoadOptions(id: "orders", extractWhere: clause))
        let result = try await engine.run(
            "SELECT COUNT(*) AS n FROM ds_orders WHERE region <> 'West'")
        await engine.close()
        #expect(result.rowCount == 1)
        guard case .int64(let counts) = result.columns[0].data else {
            Issue.record("expected a count")
            return
        }
        #expect(counts[0] == 0)
    }

    @Test(arguments: [DomainRelevance.all, .context, .relevant])
    func `filter card domains respect their relevance`(relevance: DomainRelevance) async throws {
        let west = "{\"kind\": \"list\", \"values\": [\"West\"], \"exclude\": false}"
        var other = filter("dimension", "region", west)
        other = other.replacingOccurrences(of: "\"f1\"", with: "\"f2\"")
        let own = Filter(
            id: "f1", field: "category", stage: .dimension,
            condition: .list(ListCondition(values: [], exclude: true)))
        var sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "category")], filters: [other])
        sheet.filters.append(own)

        let query = try #require(
            compileDomainQuery(
                sheet, TestSheets.orders, filter: own, need: .members, relevance: relevance))
        let all = try await DuckDB.rows(of: "SELECT DISTINCT category AS value FROM dsv_orders")
        let members = try await DuckDB.rows(of: query.sql)
        // The dimension filter on region only narrows a "relevant" list, never the others
        #expect(members.count <= all.count)
        if relevance != .relevant { #expect(members.count == all.count) }
        let inWest = try await DuckDB.rows(
            of: "SELECT DISTINCT category AS value FROM dsv_orders WHERE region = 'West'")
        if relevance == .relevant { #expect(members.count == inWest.count) }
    }

    @Test func `a range domain is the min and max of the field`() async throws {
        let own = Filter(
            id: "f1", field: "sales", stage: .dimension,
            condition: .range(RangeCondition(includeNull: false)))
        let sheet = try TestSheets.sheet(rows: [TestSheets.pill("p1", "region")])
        let query = try #require(
            compileDomainQuery(sheet, TestSheets.orders, filter: own, need: .range))
        let result = try await DuckDB.rows(of: query.sql)
        #expect(result.count == 1)
        guard case .object(let row) = result[0] else { return }
        #expect(row["min"] != nil && row["max"] != nil)

        // An aggregate's bounds come from the view's marks
        let aggregate = Filter(
            id: "f1", field: "sales", stage: .measure, aggregation: .sum,
            condition: .range(RangeCondition(includeNull: false)))
        let bounds = try #require(
            compileDomainQuery(sheet, TestSheets.orders, filter: aggregate, need: .range))
        #expect(!(try await DuckDB.rows(of: bounds.sql)).isEmpty)
    }
}
