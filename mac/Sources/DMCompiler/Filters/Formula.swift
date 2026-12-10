import DMCalc
import DMCore
import DMSpec

// Formula conditions ("Condition → By formula", and boolean formulas on the Filters shelf) to SQL,
// through the calc compiler (DMCalc/SQL, #98; port of src/compiler/filters/formula.ts). The
// formula's level decides where it runs: a row-level formula before aggregation (WHERE), an
// aggregate one after it (HAVING).

struct FormulaSql {
    var sql: String
    /// `.row` runs before aggregation (WHERE), `.aggregate` after it (HAVING)
    var level: Level
}

func formulaSql(
    _ formula: JSString, _ dataSource: DataSource, _ parameters: [Parameter], _ path: JSONPath,
    _ report: Report
) -> FormulaSql? {
    switch formulaToSql(formula, calcScope(dataSource, parameters)) {
    case .failed(let diagnostics):
        let first = diagnostics.first { $0.severity == .error } ?? diagnostics.first
        report.error(path, "Formula: \(first?.message ?? "not a valid formula")")
        return nil
    case .ok(let sql, let dataType, let level):
        guard dataType == .boolean else {
            report.error(path, "A filter formula must be true or false")
            return nil
        }
        if level == .tableCalc || level == .viewLod {
            report.error(path, "Filter formulas with table calcs or LODs are not supported yet")
            return nil
        }
        return FormulaSql(sql: sql, level: level)
    }
}
