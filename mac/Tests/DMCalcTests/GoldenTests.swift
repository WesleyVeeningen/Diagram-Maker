import DMCore
import DMSpec
import Testing

@testable import DMCalc

/// Every case of `fixtures/golden/calc`: the S-expression, data type, level, references, and the
/// diagnostics with their positions, and the SQL (or the diagnostics the SQL compiler gave).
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

        let weekStart = WeekStart(rawValue: entry["weekStart"]?.text ?? "sunday") ?? .sunday
        let scope = SqlScope(
            fields: Fixtures.everything.fields, parameters: Fixtures.everything.parameters,
            weekStart: weekStart)
        let checked = check(ast, checkEnv(scope))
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
        let result = toSql(checked, scope)
        let expectedSql = entry["sql"]?.text
        if result.sql != expectedSql {
            problems.append("sql \(result.sql ?? "nil") != \(expectedSql ?? "nil")")
        }
        let expectedSqlDiagnostics = (entry["sqlDiagnostics"]?.array ?? []).map(
            GoldenDiagnostic.init)
        if result.diagnostics.map(GoldenDiagnostic.init) != expectedSqlDiagnostics {
            problems.append(
                "sqlDiagnostics \(result.diagnostics.map(GoldenDiagnostic.init)) != \(expectedSqlDiagnostics)"
            )
        }
        return problems
    }
}
