import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// `assemble` against `fixtures/golden/assemble`: the web's grid for the rows its SQL returned.
/// Every compile golden that needs no later stage has one.
@Suite struct AssembleGoldenTests {
    static let all = Fixtures.cases(in: "golden/assemble")
    static let covered = all.filter { deferredCompileGoldens[$0] == nil }

    /// Numbers match within this, like the plan says (§5.3)
    static let tolerance = 1e-9

    @Test func `the corpus is there and the covered goldens are the ones that need no later stage`()
    {
        #expect(Self.all.count == 60)
        #expect(
            Set(deferredCompileGoldens.keys).isSubset(of: Set(Fixtures.cases(in: "golden/compile")))
        )
        #expect(!Self.covered.isEmpty)
    }

    @Test(arguments: covered)
    func `lays out the golden rows as the web grid`(name: String) throws {
        let (view, rows, expected) = try load(name)
        let grid = assemble(view, try markTable(fromRows: rows, columns: columnNames(view, rows)))
        let difference = firstDifference(gridJSON(grid), expected, tolerance: Self.tolerance)
        #expect(difference == nil, "\(difference ?? "")")
    }

    @Test(
        .enabled(if: DuckDB.executable != nil || DuckDB.required, "needs the duckdb tool"),
        arguments: covered)
    func `the emitted SQL on native DuckDB gives the web grid`(name: String) throws {
        let (view, goldenRows, expected) = try load(name)
        let golden = try CompileCase(name: name)
        let sql = try #require(view.sql)

        let native = try DuckDB.rows(of: sql, dataSource: golden.dataSource)
        let nativeDifference = firstDifference(
            .array(native), .array(goldenRows), tolerance: Self.tolerance)
        #expect(nativeDifference == nil, "rows: \(nativeDifference ?? "")")

        let table = try markTable(fromRows: native, columns: columnNames(view, goldenRows))
        let difference = firstDifference(
            gridJSON(assemble(view, table)), expected, tolerance: Self.tolerance)
        #expect(difference == nil, "grid: \(difference ?? "")")
    }

    private func load(_ name: String) throws -> (CompiledView, [JSONValue], JSONValue) {
        let golden = try CompileCase(name: name)
        let view = try #require(
            compile(golden.sheet, golden.dataSource, options: golden.options).view)
        let assembled = try Fixtures.json("golden/assemble/\(name).json")
        let rows = try #require(assembled["rows"]?.array)
        return (view, rows, try #require(assembled["grid"]))
    }

    /// The columns of a result: the keys of its first row, or the plan's columns when it has none
    private func columnNames(_ view: CompiledView, _ rows: [JSONValue]) -> [String] {
        if case .object(let first)? = rows.first { return first.keys.map(\.string) }
        return view.plan.columns.map(\.name)
    }
}
