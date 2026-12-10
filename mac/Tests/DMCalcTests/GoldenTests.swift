import DMCore
import DMSpec
import Testing

@testable import DMCalc

/// Every case of `fixtures/golden/calc`: the S-expression, data type, level, references, and the
/// diagnostics with their positions. The SQL half of each case belongs to the SQL port.
@Suite struct CalcGoldenTests {
    static let groups = [
        "aggregates", "function-examples", "literals", "lod", "logic", "operators", "parameters",
        "table-calcs",
    ]

    @Test(arguments: groups)
    func `group matches the web`(group: String) throws {
        let golden = try Fixtures.json("golden/calc/\(group).json")
        let cases = try #require(golden["cases"]?.array)
        #expect(!cases.isEmpty)

        var failures: [String] = []
        for entry in cases {
            let formulaText = try #require(entry["formula"]?.text)
            let formula = JSString(formulaText)
            let problems = compare(entry, formula: formula)
            if !problems.isEmpty {
                failures.append(
                    "\(formulaText.debugDescription): \(problems.joined(separator: "; "))")
            }
        }
        let report =
            "\(failures.count) of \(cases.count) cases differ:\n" + failures.joined(separator: "\n")
        #expect(failures.isEmpty, Comment(rawValue: report))
    }

    /// What differs between Swift's answer and the golden for one formula
    private func compare(_ entry: JSONValue, formula: JSString) -> [String] {
        var problems: [String] = []
        let expectedDiagnostics = (entry["diagnostics"]?.array ?? []).map(GoldenDiagnostic.init)

        let parsed = parse(formula)
        guard let ast = parsed.ast else {
            // A formula that doesn't parse has only diagnostics
            if entry["ok"] != .bool(false) {
                problems.append("did not parse: \(parsed.diagnostics)")
            }
            if parsed.diagnostics.map(GoldenDiagnostic.init) != expectedDiagnostics {
                problems.append(
                    "diagnostics \(parsed.diagnostics.map(GoldenDiagnostic.init)) != \(expectedDiagnostics)"
                )
            }
            return problems
        }
        if entry["ok"] == .bool(false) { problems.append("parsed, but the golden did not") }

        let checked = check(ast, Fixtures.everything)
        if toSExpr(ast) != entry["sexpr"]?.text { problems.append("sexpr \(toSExpr(ast))") }
        if checked.dataType.rawValue != entry["dataType"]?.text {
            problems.append("dataType \(checked.dataType.rawValue)")
        }
        if checked.level.rawValue != entry["level"]?.text {
            problems.append("level \(checked.level.rawValue)")
        }
        let refs = (entry["refs"]?.array ?? []).compactMap(\.text)
        if checked.refs.map(\.string) != refs { problems.append("refs \(checked.refs)") }
        let parameters = (entry["parameters"]?.array ?? []).compactMap(\.text)
        if checked.parameters.map(\.string) != parameters {
            problems.append("parameters \(checked.parameters)")
        }
        if checked.diagnostics.map(GoldenDiagnostic.init) != expectedDiagnostics {
            problems.append(
                "diagnostics \(checked.diagnostics.map(GoldenDiagnostic.init)) != \(expectedDiagnostics)"
            )
        }
        return problems
    }
}
