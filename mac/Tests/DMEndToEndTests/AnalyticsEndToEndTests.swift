import DMCompiler
import DMCore
import DMQuery
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The analytics pane end to end (#109), ported from src/render/analytics/analytics.test.ts: a
/// sheet goes through the real session (compile → DuckDB → the totals query → assemble →
/// totals placed → analytics computed → scene and overlay), and every expected number comes from
/// SQL written here by hand and run on a separate DuckDB, never from the code under test.
@MainActor @Suite(.serialized) struct AnalyticsEndToEndTests {
    /// The session with `orders.csv` open, and an engine of its own for the expected numbers
    final class Harness {
        let session: WorkbookSession
        let truth: DuckDBEngine
        let headless = Headless()

        init() async throws {
            session = WorkbookDocument().session
            try await session.openDataFile(ordersURL)
            truth = try DuckDBEngine()
            _ = try await truth.loadDataSource(.url(ordersURL), options: LoadOptions(id: "orders"))
        }

        func close() async {
            headless.check()
            await truth.close()
            await session.close()
        }

        /// Replaces Sheet 1 with this one (JSON members of a sheet) and waits for its scene
        func draw(_ members: String) async throws -> SheetView {
            let dataSourceId = try #require(session.workbook.dataSources.first?.id).string
            let text = """
                {"id": "sheet1", "name": "Sheet 1", "dataSourceId": "\(dataSourceId)",
                 "pages": [], "measureValues": [],
                 "options": {"aggregateMeasures": true, "showEmptyColumns": false, "showEmptyRows": false, "stack": "auto"},
                 \(members)}
                """
            guard case .object(var object) = try JSONParser.parse(text) else {
                throw CancellationError()
            }
            for (key, value) in Self.defaults where object[key] == nil { object[key] = value }
            let sheet = try Sheet(json: .object(object))
            let view = session.view(for: "sheet1")
            session.setViewport(Viewport(width: 960, height: 640), for: "sheet1")
            #expect(
                session.apply("Analytics test") { workbook in
                    var copy = workbook
                    copy.sheets = copy.sheets.map { $0.id == sheet.id ? sheet : $0 }
                    return copy
                })
            #expect(await view.settled() == .ready, "\(view.diagnostics)")
            return view
        }

        static let defaults: [(String, JSONValue)] = [
            ("rows", .array([])), ("columns", .array([])), ("filters", .array([])),
            ("analytics", .array([])),
            (
                "layers",
                try! JSONParser.parse(
                    """
                    [{"id": "l1", "markType": "auto", "encodings": {"detail": [], "label": [], "tooltip": []}}]
                    """)
            ),
            (
                "totals",
                try! JSONParser.parse(
                    """
                    {"columnGrandTotals": false, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
                    """)
            ),
        ]

        /// Rows of a query as text by column name (nil for null)
        func rows(_ sql: String) async throws -> [[String: String?]] {
            let result = try await truth.run(sql, tag: "test:truth")
            return (0..<result.rowCount).map { row in
                Dictionary(
                    uniqueKeysWithValues: result.columns.map { ($0.name, $0.text(at: row)) })
            }
        }

        /// One number from a query
        func scalar(_ sql: String) async throws -> Double {
            let row = try #require(try await rows(sql).first)
            let text = try #require(row.values.first ?? nil)
            return try #require(Double(text))
        }
    }

    static let sales = "SELECT region, SUM(sales) AS s FROM dsv_orders GROUP BY ALL"

    /// Region across, SUM(Sales) up: one bar per region
    static func bars(_ analytics: [String]) -> String {
        """
        "columns": [{"id": "p1", "field": "region"}],
        "rows": [{"id": "p2", "field": "sales", "aggregation": "sum"}],
        "analytics": [\(analytics.joined(separator: ", "))]
        """
    }

    static func measure(_ computation: String, field: String = "sales", aggregation: String = "sum")
        -> String
    {
        """
        {"source": "measure", "field": "\(field)", "aggregation": "\(aggregation)", "computation": "\(computation)"}
        """
    }

    static func line(
        _ id: String, _ value: String, scope: String = "table", label: String = "none",
        extra: String = ""
    ) -> String {
        """
        {"kind": "referenceLine", "id": "\(id)", "scope": "\(scope)", "axisPillId": "p2",
         "value": \(value), "label": {"mode": "\(label)"}\(extra)}
        """
    }

    func values(_ view: SheetView, _ item: String) -> [[Double]] {
        view.annotations.filter { $0.item == JSString(item) }.map(\.values)
    }

    func close(_ a: Double?, _ b: Double, _ digits: Double = 6) -> Bool {
        guard let a else { return false }
        return abs(a - b) < pow(10, -digits) * max(1, abs(b))
    }

    // MARK: Reference lines

    @Test func `average, median, min, max, sum, total and constant lines sit at the SQL values`()
        async throws
    {
        let harness = try await Harness()
        let computations = ["avg", "median", "min", "max", "sum", "total"]
        var items = computations.enumerated().map {
            Self.line("a\($0.offset + 1)", Self.measure($0.element), label: "value")
        }
        items.append(
            Self.line("a9", #"{"source": "constant", "value": 9000}"#, label: "computation"))
        let view = try await harness.draw(Self.bars(items))

        let s = "FROM (\(Self.sales))"
        let expected: [String: Double] = [
            "avg": try await harness.scalar("SELECT AVG(s) \(s)"),
            "median": try await harness.scalar("SELECT quantile_cont(s, 0.5) \(s)"),
            "min": try await harness.scalar("SELECT MIN(s) \(s)"),
            "max": try await harness.scalar("SELECT MAX(s) \(s)"),
            "sum": try await harness.scalar("SELECT SUM(s) \(s)"),
            "total": try await harness.scalar("SELECT SUM(sales) FROM dsv_orders"),
        ]
        for (index, computation) in computations.enumerated() {
            let drawn = values(view, "a\(index + 1)")
            // Table scope: one line, drawn across every pane on the axis
            #expect(!drawn.isEmpty, "\(computation)")
            for value in drawn {
                #expect(close(value.first, expected[computation]!), "\(computation): \(value)")
            }
        }
        #expect(values(view, "a9").first == [9000])

        // The constant line is far above the data: the axis grows to show it
        let scene = try #require(view.scene)
        #expect((scene.panes[0].y?.domain[1] ?? 0) >= 9000)
        // And its label says what it is
        let labels = scene.over.compactMap { shape -> String? in
            if case .text(let text) = shape { return text.text }
            return nil
        }
        #expect(labels.contains("Constant"))
        await harness.close()
    }

    @Test func `a Total of AVG(Discount) re-aggregates the rows, not the averages`() async throws {
        let harness = try await Harness()
        let view = try await harness.draw(
            """
            "columns": [{"id": "p1", "field": "region"}],
            "rows": [{"id": "p2", "field": "discount", "aggregation": "avg"}],
            "analytics": [\(Self.line("a1", Self.measure("total", field: "discount", aggregation: "avg")))]
            """)
        let total = try await harness.scalar("SELECT AVG(discount) FROM dsv_orders")
        let averageOfAverages = try await harness.scalar(
            "SELECT AVG(a) FROM (SELECT region, AVG(discount) a FROM dsv_orders GROUP BY ALL)")
        #expect(abs(total - averageOfAverages) > 1e-4)
        #expect(close(values(view, "a1").first?.first, total, 9))
        // fixtures/expected/grand-totals.json: avg_discount
        #expect(abs(total - 0.0448) < 0.00005)
        await harness.close()
    }

    @Test func `a 95% confidence interval goes around an average line`() async throws {
        let harness = try await Harness()
        let view = try await harness.draw(
            Self.bars([Self.line("a1", Self.measure("avg"), extra: #", "confidence": 0.95"#)]))
        let drawn = try #require(values(view, "a1").first)
        #expect(drawn.count == 3)
        let n = try await harness.scalar("SELECT COUNT(*) FROM (\(Self.sales))")
        let sd = try await harness.scalar("SELECT stddev_samp(s) FROM (\(Self.sales))")
        #expect(n == 4)
        // t(0.975, 3) from SciPy: stats.t.ppf(0.975, 3)
        let half = 3.1824463052837078 * sd / n.squareRoot()
        #expect(close(drawn[1], drawn[0] - half))
        #expect(close(drawn[2], drawn[0] + half))
        await harness.close()
    }

    @Test func `Pane scope draws one line per pane, Cell scope one per bar`() async throws {
        let harness = try await Harness()
        // Category across, SUM(Sales) up, a bar segment per Sub-Category: pane = category
        let pane = try await harness.draw(
            """
            "columns": [{"id": "p1", "field": "category"}],
            "rows": [{"id": "p2", "field": "sales", "aggregation": "sum"}],
            "layers": [{"id": "l1", "markType": "bar", "encodings": {"label": [], "detail": [{"id": "p3", "field": "sub_category"}], "tooltip": []}}],
            "analytics": [\(Self.line("a1", Self.measure("avg"), scope: "pane"))]
            """)
        let perCategory = try await harness.rows(
            """
            SELECT category, AVG(s) AS a FROM (SELECT category, sub_category, SUM(sales) s
            FROM dsv_orders GROUP BY ALL) GROUP BY ALL ORDER BY category
            """)
        let lines = pane.annotations.filter { $0.item == "a1" }
        #expect(lines.count == perCategory.count)
        for (line, row) in zip(lines, perCategory) {
            #expect(close(line.values.first, Double(row["a"]!!)!))
        }
        #expect(Set(lines.map(\.pane)).count == perCategory.count)

        // Quarter as a continuous axis, SUM(Sales) up, Segment on Color: cell = one quarter
        let cell = try await harness.draw(
            """
            "columns": [{"id": "p1", "field": "order_date", "kind": "continuous", "date": {"mode": "trunc", "level": "quarter"}}],
            "rows": [{"id": "p2", "field": "sales", "aggregation": "sum"}],
            "layers": [{"id": "l1", "markType": "bar", "encodings": {"color": {"id": "p3", "field": "segment"}, "label": [], "detail": [], "tooltip": []}}],
            "analytics": [\(Self.line("a1", Self.measure("max"), scope: "cell"))]
            """)
        let perQuarter = try await harness.rows(
            """
            SELECT q, MAX(s) AS m FROM (SELECT date_trunc('quarter', order_date) q, segment,
            SUM(sales) s FROM dsv_orders GROUP BY ALL) GROUP BY ALL ORDER BY q
            """)
        let cells = cell.annotations.filter { $0.item == "a1" }
        let drawn = cells.compactMap(\.values.first).sorted()
        let expected = perQuarter.map { Double($0["m"]!!)! }.sorted()
        #expect(drawn.count == expected.count)
        for (a, b) in zip(drawn, expected) { #expect(close(a, b)) }
        // A cell line spans its bar, not the pane
        let paneWidth = try #require(cell.scene?.panes.first?.rect.width)
        guard case .polyline(let points)? = cells.first?.hit, points.count == 2 else {
            Issue.record("a cell line is a polyline")
            await harness.close()
            return
        }
        #expect(points[1].x - points[0].x < paneWidth / 2)
        await harness.close()
    }

    @Test func `hovering a reference line shows its tooltip, and leaving it hides it`()
        async throws
    {
        let harness = try await Harness()
        let view = try await harness.draw(Self.bars([Self.line("a1", Self.measure("avg"))]))
        let chart = ChartView(frame: CGRect(x: 0, y: 0, width: 960, height: 640))
        chart.sheetView = view
        chart.drawContent(animated: false)
        let line = try #require(view.annotations.first { $0.item == "a1" })
        guard case .polyline(let points) = line.hit, let end = points.last else {
            Issue.record("a reference line is a polyline")
            await harness.close()
            return
        }
        // The line's right end, in the gap after the last bar
        let onLine = CGPoint(x: end.x - 2, y: end.y + 1)
        #expect(chart.mark(at: onLine) == nil)
        chart.hover(at: onLine)
        #expect(!chart.tooltip.isHidden)
        #expect(chart.hover == nil)
        chart.hover(at: CGPoint(x: end.x - 2, y: end.y + 40))
        #expect(chart.tooltip.isHidden)
        await harness.close()
    }

    // MARK: Bands and distributions

    @Test func `a reference band shades from the minimum to the maximum`() async throws {
        let harness = try await Harness()
        let band = """
            {"kind": "referenceBand", "id": "a1", "scope": "table", "axisPillId": "p2",
             "from": \(Self.measure("min")), "to": \(Self.measure("max")), "label": {"mode": "none"}}
            """
        let view = try await harness.draw(Self.bars([band]))
        let drawn = try #require(values(view, "a1").first)
        #expect(close(drawn[0], try await harness.scalar("SELECT MIN(s) FROM (\(Self.sales))")))
        #expect(close(drawn[1], try await harness.scalar("SELECT MAX(s) FROM (\(Self.sales))")))
        // The shade goes under the marks
        let scene = try #require(view.scene)
        #expect(
            scene.under.contains {
                if case .rect(let rect) = $0 { return rect.opacity != nil }
                return false
            })
        await harness.close()
    }

    @Test func `distribution bands cut percentiles, quantiles, percentages and deviations`()
        async throws
    {
        let harness = try await Harness()
        func distribution(_ id: String, _ json: String) -> String {
            """
            {"kind": "distributionBand", "id": "\(id)", "scope": "table", "axisPillId": "p2",
             "distribution": \(json), "symmetric": false, "label": {"mode": "value"}}
            """
        }
        let view = try await harness.draw(
            Self.bars([
                distribution("a1", #"{"type": "percentiles", "values": [90]}"#),
                distribution("a2", #"{"type": "percentiles", "values": [25, 75]}"#),
                distribution("a3", #"{"type": "quantiles", "tiles": 4}"#),
                distribution(
                    "a4",
                    #"{"type": "percentages", "values": [60, 80], "of": \#(Self.measure("avg"))}"#),
                distribution("a5", #"{"type": "stdDev", "factors": [-1, 1], "sample": true}"#),
                distribution("a6", #"{"type": "stdDev", "factors": [-2, 2], "sample": false}"#),
            ]))
        func q(_ p: Double) async throws -> Double {
            try await harness.scalar("SELECT quantile_cont(s, \(p)) FROM (\(Self.sales))")
        }
        func check(_ item: String, _ expected: [Double]) {
            let drawn = values(view, item).first ?? []
            #expect(drawn.count == expected.count, "\(item)")
            for (a, b) in zip(drawn, expected) { #expect(close(a, b), "\(item): \(a) vs \(b)") }
        }
        // A single percentile is a percentile line
        check("a1", [try await q(0.9)])
        check("a2", [try await q(0.25), try await q(0.75)])
        check("a3", [try await q(0.25), try await q(0.5), try await q(0.75)])
        let average = try await harness.scalar("SELECT AVG(s) FROM (\(Self.sales))")
        check("a4", [0.6 * average, 0.8 * average])
        let sample = try await harness.scalar("SELECT stddev_samp(s) FROM (\(Self.sales))")
        check("a5", [average - sample, average + sample])
        let population = try await harness.scalar("SELECT stddev_pop(s) FROM (\(Self.sales))")
        check("a6", [average - 2 * population, average + 2 * population])
        await harness.close()
    }

    // MARK: Trend lines

    static let points = """
        SELECT sub_category, SUM(sales) AS x, SUM(quantity) AS y FROM dsv_orders GROUP BY ALL
        """

    /// A mark per Sub-Category: SUM(Sales) across, SUM(Quantity) up
    static func scatter(_ model: String) -> String {
        """
        "columns": [{"id": "p1", "field": "sales", "aggregation": "sum"}],
        "rows": [{"id": "p2", "field": "quantity", "aggregation": "sum"}],
        "layers": [{"id": "l1", "markType": "circle", "encodings": {"label": [], "detail": [{"id": "p3", "field": "sub_category"}], "tooltip": []}}],
        "analytics": [{"kind": "trendLine", "id": "a1", "model": \(model), "perColor": true, "confidenceBands": true, "forceZeroIntercept": false}]
        """
    }

    func trend(_ harness: Harness, _ model: String) async throws -> SceneAnnotation {
        let view = try await harness.draw(Self.scatter(model))
        return try #require(view.annotations.first { $0.item == "a1" })
    }

    /// [model, y, x, p-value from SciPy: stats.f.sf(F, 1, n - 2) on the transformed fit]
    static let models: [(String, String, String, Double)] = [
        ("linear", "y", "x", 0.37135893692455074),
        ("logarithmic", "y", "ln(x)", 0.3563898704877019),
        ("exponential", "ln(y)", "x", 0.19419855702859715),
        ("power", "ln(y)", "ln(x)", 0.13885738975932335),
    ]

    @Test(arguments: 0..<4)
    func `a trend line fits like regr_slope and regr_r2`(index: Int) async throws {
        let (type, y, x, pValue) = Self.models[index]
        let harness = try await Harness()
        let annotation = try await trend(harness, #"{"type": "\#(type)"}"#)
        let stats = try #require(annotation.stats)
        let row = try #require(
            try await harness.rows(
                """
                SELECT regr_slope(\(y), \(x)) AS slope, regr_intercept(\(y), \(x)) AS intercept,
                regr_r2(\(y), \(x)) AS r2, regr_count(\(y), \(x)) AS n FROM (\(Self.points))
                """
            ).first)
        func number(_ key: String) -> Double { Double((row[key] ?? nil) ?? "") ?? .nan }
        #expect(Double(stats.n) == number("n"))
        #expect(close(stats.coefficients[0], number("intercept"), 8))
        #expect(close(stats.coefficients[1], number("slope"), 10))
        #expect(close(stats.rSquared, number("r2"), 10))
        #expect(close(stats.pValue, pValue, 8))
        await harness.close()
    }

    @Test func `a quadratic fits like the normal equations solved from DuckDB sums`() async throws {
        let harness = try await Harness()
        let row = try #require(
            try await harness.rows(
                """
                SELECT COUNT(*) n, SUM(x) x1, SUM(x^2) x2, SUM(x^3) x3, SUM(x^4) x4, SUM(y) y0,
                SUM(x*y) y1, SUM(x^2*y) y2 FROM (\(Self.points))
                """
            ).first)
        func v(_ key: String) -> Double { Double((row[key] ?? nil) ?? "") ?? .nan }
        func det(_ m: [[Double]]) -> Double {
            m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
                - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
                + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
        }
        // Cramer's rule on [[n x1 x2] [x1 x2 x3] [x2 x3 x4]] · c = [y0 y1 y2]
        let a = [
            [v("n"), v("x1"), v("x2")], [v("x1"), v("x2"), v("x3")], [v("x2"), v("x3"), v("x4")],
        ]
        let b = [v("y0"), v("y1"), v("y2")]
        func solve(_ column: Int) -> Double {
            det(
                a.enumerated().map { i, row in
                    row.enumerated().map { $0.offset == column ? b[i] : $0.element }
                })
                / det(a)
        }
        let stats = try #require(
            try await trend(harness, #"{"type": "polynomial", "degree": 2}"#).stats)
        #expect(close(stats.coefficients[0], solve(0), 6))
        #expect(close(stats.coefficients[1], solve(1), 9))
        #expect(abs(stats.coefficients[2] - solve(2)) < 1e-13)
        // stats.f.sf(F, 2, 7)
        #expect(close(stats.pValue, 0.6143010750340752, 8))
        await harness.close()
    }

    @Test func `the trend tooltip shows R² and the p-value`() async throws {
        let harness = try await Harness()
        let annotation = try await trend(harness, #"{"type": "linear"}"#)
        let rows = Dictionary(
            uniqueKeysWithValues: annotation.tooltip.rows.map { ($0.label, $0.value) })
        #expect(annotation.tooltip.title == "Linear trend")
        let r2 = try await harness.scalar("SELECT regr_r2(y, x) FROM (\(Self.points))")
        #expect(rows["R-squared"] == String(format: "%.4f", r2))
        #expect(rows["p-value"] == "0.3714")
        #expect(
            rows["Equation"]?.hasPrefix("y = -0.004627·x + 26") == true, "\(rows["Equation"] ?? "")"
        )
        await harness.close()
    }

    // MARK: Totals

    /// Category down, Region across, AVG(Discount) and COUNTD(Order ID) as text
    static func table(_ totals: String) -> String {
        """
        "rows": [{"id": "p1", "field": "category"}],
        "columns": [{"id": "p2", "field": "region"}],
        "layers": [{"id": "l1", "markType": "text", "encodings": {"label": [{"id": "p3", "field": "discount", "aggregation": "avg"}, {"id": "p4", "field": "order_id", "role": "measure", "aggregation": "countd"}], "detail": [], "tooltip": []}}],
        "totals": \(totals)
        """
    }

    func column(_ view: SheetView, _ pill: String) -> String {
        view.columns.first { $0.pills.contains(JSString(pill)) }?.name ?? pill
    }

    func totalRows(_ view: SheetView, _ columns: [String]) -> [[Scalar]] {
        (view.renderInput?.rows ?? []).filter(\.isTotal).map { row in
            columns.map { row[$0] ?? .null }
        }
    }

    func matches(_ got: [Scalar], _ want: [Scalar?], digits: Double = 9) -> Bool {
        guard got.count == want.count else { return false }
        return zip(got, want).allSatisfy { a, b in
            switch (a, b) {
            case (.number(let x), .number(let y)?): close(x, y, digits)
            case (_, nil): a == .null
            case (_, let y?): a == y
            }
        }
    }

    @Test func `grand totals re-aggregate in SQL, so AVG and COUNTD totals are exact`()
        async throws
    {
        let harness = try await Harness()
        let view = try await harness.draw(
            Self.table(
                """
                {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": true, "rowGrandTotalsAt": "right", "using": "automatic"}
                """))
        let columns = ["p1", "p2", "p3", "p4"].map { column(view, $0) }
        let rows = totalRows(view, columns)
        // Column grand totals: a Grand Total row, one total per region
        let perRegion = try await harness.rows(
            "SELECT region, AVG(discount) a, COUNT(DISTINCT order_id) c FROM dsv_orders GROUP BY ALL"
        )
        for expected in perRegion {
            let want: [Scalar?] = [
                nil, .string(JSString(expected["region"]!!)), .number(Double(expected["a"]!!)!),
                .number(Double(expected["c"]!!)!),
            ]
            #expect(rows.contains { matches($0, want) }, "\(want)")
        }
        // Row grand totals per category, and the corner: every order once (46, not a sum)
        let perCategory = try await harness.rows(
            "SELECT category, AVG(discount) a, COUNT(DISTINCT order_id) c FROM dsv_orders GROUP BY ALL"
        )
        for expected in perCategory {
            let want: [Scalar?] = [
                .string(JSString(expected["category"]!!)), nil, .number(Double(expected["a"]!!)!),
                .number(Double(expected["c"]!!)!),
            ]
            #expect(rows.contains { matches($0, want) }, "\(want)")
        }
        let overall = try await harness.scalar("SELECT AVG(discount) FROM dsv_orders")
        #expect(rows.contains { matches($0, [nil, nil, .number(overall), .number(46)]) })
        // An order can span categories, so adding up the categories counts some twice
        #expect(perCategory.reduce(0) { $0 + Int($1["c"]!!)! } > 46)

        // The grid grew a Grand Total row at the bottom and a column at the right
        let layout = try #require(view.renderInput?.layout)
        #expect(layout.rowHeaders.last?.label == grandTotalLabel)
        #expect(layout.colHeaders.last?.label == grandTotalLabel)
        #expect(layout.panes.count == (perCategory.count + 1) * (perRegion.count + 1))
        await harness.close()
    }

    @Test func `subtotals sit under each outer member and total only the surviving marks`()
        async throws
    {
        let harness = try await Harness()
        let view = try await harness.draw(
            """
            "rows": [{"id": "p1", "field": "region", "subtotals": true}, {"id": "p2", "field": "category"}],
            "layers": [{"id": "l1", "markType": "text", "encodings": {"label": [{"id": "p3", "field": "sales", "aggregation": "sum"}], "detail": [], "tooltip": []}}],
            "filters": [{"id": "f1", "field": "profit", "stage": "measure", "aggregation": "sum", "condition": {"kind": "range", "min": 0, "includeNull": false}}],
            "totals": {"columnGrandTotals": true, "columnGrandTotalsAt": "top", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
            """)
        let columns = ["p1", "p2", "p3"].map { column(view, $0) }
        let rows = totalRows(view, columns)
        let surviving = """
            SELECT region, category, SUM(sales) s FROM dsv_orders GROUP BY ALL
            HAVING SUM(profit) >= 0
            """
        for expected in try await harness.rows(
            "SELECT region, SUM(s) s FROM (\(surviving)) GROUP BY ALL")
        {
            let want: [Scalar?] = [
                .string(JSString(expected["region"]!!)), nil, .number(Double(expected["s"]!!)!),
            ]
            #expect(rows.contains { matches($0, want, digits: 6) }, "\(want)")
        }
        // architecture.md §7.5: the grand total of the surviving marks is 13,532.75
        #expect(close(try await harness.scalar("SELECT SUM(s) FROM (\(surviving))"), 13532.75, 2))
        #expect(rows.contains { matches($0, [nil, nil, .number(13532.75)], digits: 6) })

        // Grand Total on top, then each region with a Total line closing its group
        let headers = try #require(view.renderInput?.layout.rowHeaders)
        #expect(headers.first?.label == grandTotalLabel)
        for region in headers.dropFirst() {
            #expect(region.children.last?.label == subtotalLabel)
        }
        await harness.close()
    }

    @Test func `two-pass totals aggregate the marks shown`() async throws {
        let harness = try await Harness()
        let view = try await harness.draw(
            Self.table(
                """
                {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "avg"}
                """))
        let rows = totalRows(view, [column(view, "p2"), column(view, "p4")])
        let expected = try await harness.rows(
            """
            SELECT region, AVG(c) c FROM (SELECT region, category, COUNT(DISTINCT order_id) c
            FROM dsv_orders GROUP BY ALL) GROUP BY ALL
            """)
        for row in expected {
            let want: [Scalar?] = [
                .string(JSString(row["region"]!!)), .number(Double(row["c"]!!)!),
            ]
            #expect(rows.contains { matches($0, want) }, "\(want)")
        }
        await harness.close()
    }

    @Test func `the axis grows to fit a grand total bar`() async throws {
        let harness = try await Harness()
        let view = try await harness.draw(
            """
            "rows": [{"id": "p1", "field": "region"}],
            "columns": [{"id": "p2", "field": "sales", "aggregation": "sum"}],
            "totals": {"columnGrandTotals": true, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}
            """)
        let axis = try #require(view.renderInput?.layout.axes.first)
        guard case .numbers(_, let high) = axis.domain else {
            Issue.record("a numeric axis")
            await harness.close()
            return
        }
        // fixtures/expected/grand-totals.json: sum_sales
        #expect(close(high, 15997.75, 6))
        // The grand total is a bar like the others, read back with the marks
        let marks = view.drawnMarks()
        #expect(marks.count == 5)
        #expect(
            marks.contains {
                guard case .number(let sales)? = $0.values["SUM(Sales)"] else { return false }
                return $0.values["Region"] == .null && close(sales, 15997.75, 9)
            }, "\(marks.map(\.values))")
        #expect(view.diagnostics.isEmpty)
        await harness.close()
    }
}
