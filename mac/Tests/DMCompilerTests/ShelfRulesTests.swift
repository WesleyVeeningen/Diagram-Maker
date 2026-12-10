import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// What `compile` does with the pills on each shelf: discrete first, then continuous
/// (vizql.md §4), and an error, never a guess, for anything else
@Suite struct ShelfRulesTests {
    private func errors(_ result: CompileResult) -> [String] {
        result.diagnostics.filter { $0.severity == .error }.map(\.message)
    }

    @Test func `discrete pills then continuous pills draw headers and an axis`() throws {
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "sales", aggregation: "sum")],
            rows: [TestSheets.pill("p2", "region"), TestSheets.pill("p3", "category")])
        let view = try TestSheets.view(sheet)
        #expect(view.paneLayout.rows.algebra == "Region / Category")
        #expect(view.paneLayout.rows.headers.map(\.column) == ["d0", "d1"])
        #expect(view.paneLayout.columns.algebra == "SUM(Sales)")
        #expect(view.paneLayout.columns.axes.count == 1)
    }

    @Test func `a discrete pill after a continuous one is an error, not a guess`() throws {
        let sheet = try TestSheets.sheet(
            columns: [
                TestSheets.pill("p1", "sales", aggregation: "sum"), TestSheets.pill("p2", "region"),
            ])
        let result = TestSheets.compiled(sheet)
        #expect(result.view == nil)
        #expect(errors(result) == ["Put discrete fields before continuous fields on Columns"])
        #expect(result.diagnostics.first?.path == path("columns", 1))
    }

    @Test func `the rule holds on Rows and names Rows`() throws {
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "profit", aggregation: "sum"),
                TestSheets.pill("p2", "category"),
            ])
        #expect(
            errors(TestSheets.compiled(sheet))
                == ["Put discrete fields before continuous fields on Rows"])
    }

    @Test func `every misplaced discrete pill is reported`() throws {
        let sheet = try TestSheets.sheet(
            columns: [
                TestSheets.pill("p1", "sales", aggregation: "sum"), TestSheets.pill("p2", "region"),
                TestSheets.pill("p3", "category"),
            ])
        #expect(
            TestSheets.compiled(sheet).diagnostics.map(\.path) == [
                path("columns", 1), path("columns", 2),
            ])
    }

    @Test func `a pill whose field is gone is an error with its path`() throws {
        let sheet = try TestSheets.sheet(rows: [TestSheets.pill("p1", "nope")])
        let result = TestSheets.compiled(sheet)
        #expect(errors(result) == ["Field \"nope\" doesn't exist"])
        #expect(result.diagnostics.first?.path == path("rows", 0))
    }

    @Test func `a sheet of another data source is refused`() throws {
        var sheet = try TestSheets.sheet()
        sheet.dataSourceId = "other"
        let result = TestSheets.compiled(sheet)
        #expect(errors(result) == ["Sheet uses data source \"other\""])
        #expect(result.diagnostics.first?.path == path("dataSourceId"))
    }

    @Test func `a dual axis shares the slot of the continuous pill before it`() throws {
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "sales", aggregation: "sum"),
                TestSheets.pill(
                    "p2", "profit", aggregation: "sum",
                    extra: "\"dualAxis\": {\"synchronized\": true}"),
            ])
        let rows = try TestSheets.view(sheet).paneLayout.rows
        #expect(rows.axes.count == 1)
        #expect(rows.axes[0].pills.map(\.pill) == ["p1", "p2"])
        #expect(rows.axes[0].synchronized)
        #expect(rows.algebra == "dual(SUM(Sales), SUM(Profit))")
    }

    @Test func `a dual axis with nothing before it is an error`() throws {
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill(
                    "p1", "profit", aggregation: "sum",
                    extra: "\"dualAxis\": {\"synchronized\": false}")
            ])
        #expect(
            errors(TestSheets.compiled(sheet))
                == ["Dual axis needs one continuous field right before it"])
    }

    @Test func `a third pill cannot join a dual axis`() throws {
        let dual = "\"dualAxis\": {\"synchronized\": false}"
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "sales", aggregation: "sum"),
                TestSheets.pill("p2", "profit", aggregation: "sum", extra: dual),
                TestSheets.pill("p3", "quantity", aggregation: "sum", extra: dual),
            ])
        #expect(
            errors(TestSheets.compiled(sheet))
                == ["Dual axis needs one continuous field right before it"])
    }

    @Test func `pages only take discrete fields`() throws {
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")],
            pages: [TestSheets.pill("p2", "sales", aggregation: "sum")])
        let result = TestSheets.compiled(sheet)
        #expect(errors(result) == ["Pages only takes discrete fields"])
        #expect(result.diagnostics.first?.path == path("pages", 0))
    }

    @Test func `Measure Values only holds measures`() throws {
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "$measure_names")],
            rows: [TestSheets.pill("p2", "region")],
            measureValues: [TestSheets.pill("p3", "region")])
        #expect(errors(TestSheets.compiled(sheet)) == ["Measure Values only holds measures"])
    }

    @Test func `Measure Names without Measure Values measures is an error`() throws {
        let sheet = try TestSheets.sheet(columns: [TestSheets.pill("p1", "$measure_names")])
        #expect(errors(TestSheets.compiled(sheet)) == ["Measure Values has no measures"])
    }

    @Test func `Shape only takes discrete fields`() throws {
        let layer = """
            {"id": "l1", "markType": "shape", "encodings": {"shape": \(TestSheets.pill("p2", "sales", aggregation: "sum")), "detail": [], "label": [], "tooltip": []}}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")], layers: [layer])
        let result = TestSheets.compiled(sheet)
        #expect(errors(result) == ["Shape only takes discrete fields"])
        #expect(result.diagnostics.first?.path == path("layers", 0, "encodings", "shape"))
    }

    @Test func `Show Empty crosses the levels of a shelf`() throws {
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region"), TestSheets.pill("p2", "category")],
            showEmptyRows: true)
        let rows = try TestSheets.view(sheet).paneLayout.rows
        #expect(rows.headers.map(\.join) == [.nest, .cross])
        #expect(rows.algebra == "Region × Category")
    }

    @Test func `a dimension on Tooltip does not split marks`() throws {
        let layer = """
            {"id": "l1", "markType": "text", "encodings": {"tooltip": [\(TestSheets.pill("p2", "category"))], "detail": [], "label": []}}
            """
        let sheet = try TestSheets.sheet(
            rows: [TestSheets.pill("p1", "region")], layers: [layer])
        let view = try TestSheets.view(sheet)
        #expect(view.plan.lod == ["d0"])
        #expect(view.plan.columns.last?.sql.hasPrefix("CASE WHEN MIN(\"category\")") == true)
        // The caption is the pill's: a dimension on Tooltip keeps its own name, as on the web
        #expect(view.plan.columns.last?.caption == "Category")
    }

    @Test func `a dimension on Detail splits marks`() throws {
        let layer = """
            {"id": "l1", "markType": "circle", "encodings": {"detail": [\(TestSheets.pill("p2", "category"))], "label": [], "tooltip": []}}
            """
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p3", "sales", aggregation: "sum")],
            rows: [TestSheets.pill("p1", "region")], layers: [layer])
        #expect(try TestSheets.view(sheet).plan.lod == ["d0", "d1"])
    }

    @Test func `two pills that ask for the same thing share one column`() throws {
        let layer = """
            {"id": "l1", "markType": "text", "encodings": {"label": [\(TestSheets.pill("p3", "sales", aggregation: "sum"))], "detail": [], "tooltip": []}}
            """
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "sales", aggregation: "sum")],
            rows: [TestSheets.pill("p2", "region")], layers: [layer])
        let view = try TestSheets.view(sheet)
        #expect(view.plan.columns.map(\.name) == ["d0", "m0"])
        #expect(view.plan.columns[1].pills == ["p1", "p3"])
    }

    @Test func `measures that cannot take an aggregation are errors`() throws {
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "region", aggregation: "sum", extra: "\"role\": \"measure\"")
            ])
        #expect(errors(TestSheets.compiled(sheet)) == ["Can't use sum on \"Region\""])
    }

    @Test func `an aggregation that is agg belongs to a calc`() throws {
        let sheet = try TestSheets.sheet(
            rows: [
                TestSheets.pill("p1", "sales", aggregation: "agg", extra: "\"role\": \"measure\"")
            ])
        #expect(
            errors(TestSheets.compiled(sheet))
                == ["\"Sales\" can only be aggregated by its own calc"])
    }

    @Test func `no pills at all is a sheet with nothing to query`() throws {
        let view = try TestSheets.view(try TestSheets.sheet())
        #expect(view.sql == nil)
        #expect(view.paneLayout.columns.algebra == "∅")
    }

    @Test func `disaggregated measures are one mark per row`() throws {
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "sales", aggregation: "sum")],
            rows: [TestSheets.pill("p2", "profit", aggregation: "sum")], aggregate: false)
        let view = try TestSheets.view(sheet)
        #expect(
            normalizedSQL(try #require(view.sql))
                == "WITH marks AS ( SELECT \"sales\" AS \"m0\", \"profit\" AS \"m1\" FROM \"dsv_orders\" ) SELECT * FROM marks"
        )
    }

    @Test func `the source relation can be named`() throws {
        let sheet = try TestSheets.sheet(rows: [TestSheets.pill("p1", "region")])
        let view = try TestSheets.view(sheet, options: CompileOptions(source: "my view"))
        #expect(try #require(view.sql).contains("FROM \"my view\""))
    }

    @Test func `the Automatic mark is picked per card and marked as automatic`() throws {
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p1", "sales", aggregation: "sum")],
            rows: [TestSheets.pill("p2", "region")])
        let layer = try #require(try TestSheets.view(sheet).paneLayout.layers.first)
        #expect(layer.markType == .bar)
        #expect(layer.automatic)
        #expect(layer.stacked)
    }
}
