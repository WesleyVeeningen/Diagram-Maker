import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// What `assemble` does beyond the goldens: ordering, padding, the guard rails
@Suite struct AssembleTests {
    private func table(_ columns: [String: [String]], numbers: [String: [Double]] = [:])
        -> MarkTable
    {
        var all: [ResultColumn] = columns.sorted { $0.key < $1.key }.map {
            ResultColumn(name: $0.key, data: .text($0.value))
        }
        all += numbers.sorted { $0.key < $1.key }.map {
            ResultColumn(name: $0.key, data: .number($0.value))
        }
        return MarkTable(columns: all)
    }

    private func view(rows: [String], columns: [String] = [], showEmptyRows: Bool = false) throws
        -> CompiledView
    {
        try TestSheets.view(
            TestSheets.sheet(
                columns: columns.enumerated().map { TestSheets.pill("c\($0.offset)", $0.element) },
                rows: rows.enumerated().map { TestSheets.pill("r\($0.offset)", $0.element) },
                showEmptyRows: showEmptyRows))
    }

    // MARK: guard rails

    @Test func `more than 2,500 panes is a warning, not a frozen app`() throws {
        // 60 orders by 50 customers: every pair is a mark, so every pane has one
        let orders = (0..<60).flatMap { order in (0..<50).map { _ in "ORD-\(order)" } }
        let customers = (0..<60).flatMap { _ in (0..<50).map { "Customer \($0)" } }
        // Columns are planned first, so the customer is d0 and the order d1
        let compiled = try view(rows: ["order_id"], columns: ["customer_name"])
        let grid = assemble(compiled, table(["d0": customers, "d1": orders]))
        #expect(grid.rows.count * grid.cols.count == 3000)
        #expect(grid.panes.isEmpty)
        #expect(grid.warnings.map(\.message) == ["The view has 3000 panes, more than 2500"])
        #expect(grid.warnings.first?.severity == .warning)
        // The headers are still there, so the UI can say what the view would be
        #expect(grid.rowHeaders.count == 60)
        #expect(grid.colHeaders.count == 50)
    }

    @Test func `the pane limit can be raised`() throws {
        let compiled = try view(rows: ["region"], columns: ["category"])
        let result = table(["d0": ["a", "a", "b", "b"], "d1": ["x", "y", "x", "y"]])
        #expect(assemble(compiled, result, options: .init(maxPanes: 3)).panes.isEmpty)
        #expect(assemble(compiled, result, options: .init(maxPanes: 4)).panes.count == 4)
    }

    @Test func `more marks than the cap is a warning and nothing is laid out`() throws {
        let compiled = try view(rows: ["region"])
        let regions = (0..<120).map { "Region \($0)" }
        let result = table(["d0": regions])
        let grid = assemble(compiled, result, options: .init(maxMarks: 100))
        #expect(grid.warnings.map(\.message) == ["The view has 120 marks, more than 100"])
        #expect(grid.panes.isEmpty)
        #expect(grid.rowHeaders.isEmpty)
        // The marks are kept, so "show anyway" has something to draw
        #expect(grid.marks.rowCount == 120)

        let shown = assemble(compiled, result, options: .init(maxMarks: nil))
        #expect(shown.warnings.isEmpty)
        #expect(shown.rowHeaders.count == 120)
    }

    @Test func `the cap counts the marks the Measure Values unpivot makes`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                columns: [TestSheets.pill("p1", "$measure_names")],
                rows: [TestSheets.pill("p2", "region")],
                measureValues: [
                    TestSheets.pill("p4", "sales", aggregation: "sum"),
                    TestSheets.pill("p5", "profit", aggregation: "sum"),
                ]))
        let result = MarkTable(columns: [
            ResultColumn(name: "d0", data: .text(["a", "b", "c"])),
            ResultColumn(name: "m0", data: .number([1, 2, 3])),
            ResultColumn(name: "m1", data: .number([4, 5, 6])),
        ])
        let grid = assemble(compiled, result, options: .init(maxMarks: 5))
        #expect(grid.warnings.map(\.message) == ["The view has 6 marks, more than 5"])
        #expect(assemble(compiled, result, options: .init(maxMarks: 6)).marks.rowCount == 6)
    }

    // MARK: ordering

    @Test func `text sorts by code point and nulls go last`() throws {
        let compiled = try view(rows: ["city"])
        let result = MarkTable(columns: [
            ResultColumn(
                name: "d0", data: .text(["東京", "Zürich", "", "Amsterdam", "😀", "｡"]),
                valid: [true, true, false, true, true, true])
        ])
        let values = assemble(compiled, result).rows.map(\.tuple[0])
        #expect(values == ["Amsterdam", "Zürich", "東京", "｡", "😀", .null])
    }

    @Test func `a descending sort still puts nulls last`() throws {
        let sort = "\"sort\": {\"by\": \"alphabetic\", \"direction\": \"desc\"}"
        let compiled = try TestSheets.view(
            TestSheets.sheet(rows: [TestSheets.pill("p1", "region", extra: sort)]))
        let result = MarkTable(columns: [
            ResultColumn(
                name: "d0", data: .text(["b", "", "a", "c"]), valid: [true, false, true, true])
        ])
        #expect(assemble(compiled, result).rows.map(\.tuple[0]) == ["c", "b", "a", .null])
    }

    @Test func `a manual sort puts its members first and the rest after, ascending`() throws {
        let sort = "\"sort\": {\"by\": \"manual\", \"values\": [\"West\", \"East\"]}"
        let compiled = try TestSheets.view(
            TestSheets.sheet(rows: [TestSheets.pill("p1", "region", extra: sort)]))
        let result = table(["d0": ["South", "East", "North", "West"]])
        #expect(
            assemble(compiled, result).rows.map(\.tuple[0]) == ["West", "East", "North", "South"])
    }

    @Test func `e and e with a combining accent are two members`() throws {
        let compiled = try view(rows: ["region"])
        let result = table(["d0": ["e\u{301}", "\u{e9}"]])
        #expect(assemble(compiled, result).rows.count == 2)
    }

    // MARK: nest and cross

    @Test func `nest keeps only the combinations in the data`() throws {
        let compiled = try view(rows: ["region", "category"])
        let result = table(["d0": ["a", "a", "b"], "d1": ["x", "y", "x"]])
        let grid = assemble(compiled, result)
        #expect(grid.rows.map(\.tuple) == [["a", "x"], ["a", "y"], ["b", "x"]])
        #expect(grid.rowHeaders.map(\.span) == [2, 1])
        #expect(grid.rowHeaders[0].children.map(\.start) == [0, 1])
    }

    @Test func `Show Empty crosses every member of each level`() throws {
        let compiled = try view(rows: ["region", "category"], showEmptyRows: true)
        let result = table(["d0": ["a", "a", "b"], "d1": ["x", "y", "x"]])
        let grid = assemble(compiled, result)
        #expect(grid.rows.map(\.tuple) == [["a", "x"], ["a", "y"], ["b", "x"], ["b", "y"]])
        // The padded combination has a pane and no mark
        #expect(grid.panes.map(\.marks.count) == [1, 1, 1, 0])
    }

    @Test func `pages split the marks and the page being shown is clamped`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                rows: [TestSheets.pill("p1", "region")], pages: [TestSheets.pill("p2", "category")])
        )
        let result = table(["d0": ["a", "b", "a"], "d1": ["x", "x", "y"]])
        let first = assemble(compiled, result)
        #expect(first.pages == [["x"], ["y"]])
        #expect(first.marks.rowCount == 2)
        let second = assemble(compiled, result, options: .init(page: 1))
        #expect(second.marks.rowCount == 1)
        #expect(second.rows.map(\.tuple) == [["a"]])
        #expect(assemble(compiled, result, options: .init(page: 9)).page == 1)
        #expect(assemble(compiled, result, options: .init(page: -3)).page == 0)
    }

    @Test func `a result without rows has no headers and no marks`() throws {
        let compiled = try view(rows: ["region"])
        let result = MarkTable(columns: [ResultColumn(name: "d0", data: .text([]))])
        let grid = assemble(compiled, result)
        #expect(grid.rowHeaders.isEmpty)
        #expect(grid.marks.rowCount == 0)
        // One empty tuple is one line of panes, even over nothing
        #expect(grid.cols.count == 1)
    }

    // MARK: axes

    @Test func `an aggregated measure includes zero in its axis and a stack adds up`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                columns: [TestSheets.pill("c", "category")],
                rows: [TestSheets.pill("m", "sales", aggregation: "sum")], stack: "on"))
        let result = MarkTable(columns: [
            ResultColumn(name: "d0", data: .text(["a", "a", "b"])),
            ResultColumn(name: "m0", data: .number([5, 7, 3])),
        ])
        // Marks stack when they share a pane and a position: a's two marks make 12
        #expect(assemble(compiled, result).axes.first?.domain == .numeric(0, 12))
    }

    @Test func `negative marks stack away from zero separately`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                columns: [TestSheets.pill("c", "category")],
                rows: [TestSheets.pill("m", "profit", aggregation: "sum")], stack: "on"))
        let result = MarkTable(columns: [
            ResultColumn(name: "d0", data: .text(["a", "a", "a"])),
            ResultColumn(name: "m0", data: .number([5, -2, -4])),
        ])
        #expect(assemble(compiled, result).axes.first?.domain == .numeric(-6, 5))
    }

    @Test func `an axis over no values is a zero range, or none for a dimension`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(rows: [TestSheets.pill("m", "profit", aggregation: "sum")]))
        let empty = MarkTable(columns: [ResultColumn(name: "m0", data: .number([]))])
        #expect(assemble(compiled, empty).axes.first?.domain == .numeric(0, 0))
        let nulls = MarkTable(columns: [
            ResultColumn(name: "m0", data: .number([0, 0]), valid: [false, false])
        ])
        #expect(assemble(compiled, nulls).axes.first?.domain == .numeric(0, 0))
    }

    @Test func `an axis over dates is its first and last date`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(rows: [
                TestSheets.pill("m", "order_date", date: TestSheets.trunc("month"))
            ]))
        let result = MarkTable(columns: [
            ResultColumn(name: "d0", data: .text(["2024-03-01", "2023-01-01", "2023-12-01"]))
        ])
        #expect(assemble(compiled, result).axes.first?.domain == .text("2023-01-01", "2024-03-01"))
    }

    @Test func `synchronized dual axes share one range`() throws {
        let dual = "\"dualAxis\": {\"synchronized\": true}"
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                rows: [
                    TestSheets.pill("a", "sales", aggregation: "sum"),
                    TestSheets.pill("b", "profit", aggregation: "sum", extra: dual),
                ]))
        let result = MarkTable(columns: [
            ResultColumn(name: "m0", data: .number([100])),
            ResultColumn(name: "m1", data: .number([-5])),
        ])
        let axes = assemble(compiled, result).axes
        #expect(axes.map(\.side) == [.primary, .secondary])
        #expect(axes.map(\.domain) == [.numeric(-5, 100), .numeric(-5, 100)])
    }

    // MARK: Measure Names and Measure Values

    @Test func `the unpivot makes one mark per measure and keeps the marks together`() throws {
        let compiled = try TestSheets.view(
            TestSheets.sheet(
                columns: [TestSheets.pill("p1", "$measure_names")],
                rows: [TestSheets.pill("p2", "region")],
                measureValues: [
                    TestSheets.pill("p4", "sales", aggregation: "sum"),
                    TestSheets.pill("p5", "quantity", aggregation: "sum"),
                ]))
        let result = MarkTable(columns: [
            ResultColumn(name: "d0", data: .text(["a", "b"])),
            ResultColumn(name: "m0", data: .number([10, 20])),
            ResultColumn(name: "m1", data: .number([1, 2]), valid: [true, false]),
        ])
        let marks = assemble(compiled, result).marks
        #expect(marks.rowCount == 4)
        #expect((0..<4).map { marks.scalar("d0", at: $0) } == ["a", "a", "b", "b"])
        #expect(
            (0..<4).map { marks.scalar(measureNamesColumn, at: $0) } == ["p4", "p5", "p4", "p5"])
        #expect((0..<4).map { marks.scalar(measureValuesColumn, at: $0) } == [10, 1, 20, .null])
    }
}
