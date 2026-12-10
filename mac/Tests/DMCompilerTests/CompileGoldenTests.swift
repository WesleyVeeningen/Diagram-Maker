import DMCore
import DMSpec
import Testing

@testable import DMCompiler

/// The compile goldens that need a stage a later issue owns, with the issue that owns it. They
/// must not compile quietly: each one fails with a "not supported yet" error (or, for totals,
/// carries a warning), so a view never shows unfiltered or uncalculated numbers as if they were
/// right. When an issue lands its stage, its cases leave this list.
///
///   #93  filters and sorting in the compiler (filters, data source filters, sort by a field)
///   #98  calculated fields: calculations to SQL
///   #106 table calculations
///   #107 LOD expressions
///   #108 parameters, sets, groups, bins and hierarchies
///   #109 the analytics pane, with totals
let deferredCompileGoldens: [String: String] = [
    "everything-dashboard-sheet1": "#93 filters, data source filters, sort by field; #106; #109",
    "everything-dashboard-sheet2": "#93 data source filters; #109 totals",
    "everything-dashboard-sheet3": "#93 data source filters",
    "everything-data-sheet1": "#93 data source filters; #98 calc; #108 group",
    "everything-sheet-sheet1": "#93 filters, data source filters, sort by field; #106; #109",
    "everything-sheet-sheet2": "#93 data source filters; #109 totals",
    "everything-sheet-sheet3": "#93 data source filters",
    "example-dashboard-sheet1": "#93 filters, data source filters; #98 calc",
    "example-dashboard-sheet2": "#93 filters, data source filters; #106",
    "example-dashboard-sheet3": "#93 filters, data source filters, sort by field; #108 group",
    "example-ex9-sheet1": "#93 filters",
    "oop-2-1-top-n-in-context": "#93 filters",
    "oop-2-1-top-n-then-region": "#93 filters",
    "oop-2-2-condition-in-context": "#93 filters",
    "oop-2-2-condition-sees-every-category": "#93 filters",
    "oop-2-3-dimension-filter": "#93 filters",
    "oop-2-3-real-percent-of-total": "#93 filters; #106",
    "oop-2-3-table-calc-filter": "#93 filters",
    "oop-2-4-date-filter-step-5": "#93 filters",
    "oop-2-4-date-filter-step-9": "#93 filters",
    "oop-2-4-real-running-total": "#93 filters; #106",
    "oop-2-5-measure-filter-before-totals": "#93 filters",
    "oop-2-5-region-category-measure-filter": "#93 filters",
    "oop-2-5-table-calc-filter-keeps-totals": "#93 filters",
    "oop-2-6-measure-filter-bars": "#93 filters",
    "oop-2-6-table-calc-filter-bars": "#93 filters",
    "oop-2-7-data-source-filter": "#93 data source filters",
    "view-aggregate-calc": "#98 calc",
    "view-difference": "#106",
    "view-exclude-lod": "#107",
    "view-fixed-lod": "#107",
    "view-grand-totals": "#109 totals",
    "view-group": "#108 group",
    "view-moving-average": "#106",
    "view-parameter-calc": "#98 calc",
    "view-percent-difference": "#106",
    "view-percent-of-total": "#106",
    "view-percentile": "#106",
    "view-range-parameter-filter": "#93 filters",
    "view-rank": "#106",
    "view-relative-date-now": "#93 filters",
    "view-row-level-calc": "#98 calc",
    "view-running-total": "#106",
    "view-set": "#108 set",
    "view-sorted-by-field": "#93 sort by field",
    "view-subtotals": "#109 totals",
    "view-top-n-parameter-filter": "#93 filters",
    "view-week-day-calc": "#98 calc",
    "view-wildcard-filter": "#93 filters",
]

/// The web compiler's output on every compile golden (`fixtures/golden/compile`). The SQL is
/// compared after whitespace normalisation; the pane layout, plan and diagnostics are compared as
/// values.
@Suite struct CompileGoldenTests {
    static let all = Fixtures.cases(in: "golden/compile")
    static let covered = all.filter { deferredCompileGoldens[$0] == nil }

    @Test func `the corpus is there and every deferred case is one of its files`() {
        #expect(Self.all.count == 70)
        #expect(Set(deferredCompileGoldens.keys).isSubset(of: Set(Self.all)))
    }

    @Test(arguments: covered)
    func `compiles to what the web compiler wrote`(name: String) throws {
        let golden = try CompileCase(name: name)
        let actual = compileResultJSON(
            compile(golden.sheet, golden.dataSource, options: golden.options))
        #expect(
            firstDifference(normalized(actual), normalized(golden.result)) == nil,
            "\(firstDifference(normalized(actual), normalized(golden.result)) ?? "")")
    }

    @Test(arguments: Self.all.filter { deferredCompileGoldens[$0] != nil })
    func `a case that needs a later stage never compiles quietly`(name: String) throws {
        let golden = try CompileCase(name: name)
        let result = compile(golden.sheet, golden.dataSource, options: golden.options)
        let warned = result.diagnostics.contains { $0.severity == .warning }
        #expect(
            result.view == nil || warned,
            "\(name) needs \(deferredCompileGoldens[name] ?? "") but compiled without a diagnostic")
        // The list stays honest: a case that already matches doesn't belong on it
        #expect(
            firstDifference(normalized(compileResultJSON(result)), normalized(golden.result))
                != nil,
            "\(name) matches its golden now, so take it off the deferred list")
    }
}

private func normalized(_ result: JSONValue) -> JSONValue {
    guard case .object(var record) = result, let sql = result["sql"]?.text else { return result }
    record["sql"] = .string(normalizedSQL(sql))
    return .object(record)
}
