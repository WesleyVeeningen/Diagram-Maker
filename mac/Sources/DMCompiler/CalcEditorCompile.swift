import DMCalc
import DMCore
import DMSpec

/// The SQL compiler's verdict on a formula that already checks: what the calc editor shows before
/// Save, like an LOD expression this build can't run yet (`AnalyzeEnv.compile` in DMAppUI). The
/// formula reads fields the way a view would, so bins, groups and sets work inside it too.
public func calcCompileDiagnostics(
    _ formula: String, dataSource: DataSource, parameters: [Parameter], fieldId: Id? = nil
) -> [CalcDiagnostic] {
    switch formulaToSql(formula, calcScope(dataSource, parameters), fieldId: fieldId) {
    case .ok: []
    case .failed(let diagnostics): diagnostics
    }
}
