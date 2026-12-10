import DMCalc
import DMCore
import DMSpec
import Foundation

// Checks a formula on every keystroke and works out the field it would become (port of
// src/ui/calc-editor/analyze.ts). Errors come from DMCalc's parser and checker. The web also runs
// the SQL compiler here so "not supported yet" shows in the editor; on the Mac that compiler is a
// separate module, so it comes in through `AnalyzeEnv.compile` and the editor never depends on it.

/// How a calc shows up in the data pane and what a pill of it starts as
nonisolated public struct FieldShape: Hashable, Sendable {
    public var dataType: DataType
    public var role: Role
    public var kind: Kind
    public var defaultAggregation: Aggregation

    public init(dataType: DataType, role: Role, kind: Kind, defaultAggregation: Aggregation) {
        self.dataType = dataType
        self.role = role
        self.kind = kind
        self.defaultAggregation = defaultAggregation
    }

    /// Tableau's defaults: an aggregate calc is a measure that can only be AGG. A row-level number
    /// is a SUM measure; anything else (text, dates, booleans) is a dimension.
    public init(level: Level, dataType: DataType) {
        if level == .aggregate {
            self.init(
                dataType: dataType, role: .measure, kind: .continuous, defaultAggregation: .agg)
        } else if dataType == .integer || dataType == .float {
            self.init(
                dataType: dataType, role: .measure, kind: .continuous, defaultAggregation: .sum)
        } else {
            let aggregation: Aggregation = isDateType(dataType) ? .max : .countd
            self.init(
                dataType: dataType, role: .dimension, kind: .discrete,
                defaultAggregation: aggregation)
        }
    }
}

nonisolated public struct Analysis: Hashable, Sendable {
    public var diagnostics: [CalcDiagnostic]
    public var level: Level?
    /// Set when the formula can be saved
    public var shape: FieldShape?

    public init(diagnostics: [CalcDiagnostic] = [], level: Level? = nil, shape: FieldShape? = nil) {
        self.diagnostics = diagnostics
        self.level = level
        self.shape = shape
    }

    public var errors: [CalcDiagnostic] { diagnostics.filter { $0.severity == .error } }
}

nonisolated public struct AnalyzeEnv: Sendable {
    public var dataSource: DataSource
    public var parameters: [Parameter]
    /// The calc being edited, so a formula that refers to itself is caught
    public var fieldId: Id?
    /// Problems a later stage finds in a formula that checks, like the SQL compiler's "not
    /// supported yet". Wired by whoever owns that stage; the editor runs without it.
    public var compile: (@Sendable (String) -> [CalcDiagnostic])?

    public init(
        dataSource: DataSource, parameters: [Parameter], fieldId: Id? = nil,
        compile: (@Sendable (String) -> [CalcDiagnostic])? = nil
    ) {
        self.dataSource = dataSource
        self.parameters = parameters
        self.fieldId = fieldId
        self.compile = compile
    }
}

nonisolated func isBlank(_ text: String) -> Bool {
    text.allSatisfy(\.isWhitespace)
}

nonisolated public func analyzeFormula(_ formula: String, _ env: AnalyzeEnv) -> Analysis {
    if isBlank(formula) { return Analysis() }

    let checked = checkFormula(
        formula,
        CheckEnv(
            fields: env.dataSource.fields, parameters: env.parameters,
            dataSourceName: env.dataSource.name, fieldId: env.fieldId))
    if checked.diagnostics.contains(where: { $0.severity == .error }) {
        return Analysis(diagnostics: checked.diagnostics, level: checked.level)
    }

    if let compile = env.compile {
        let compiled = compile(formula)
        if compiled.contains(where: { $0.severity == .error }) {
            return Analysis(diagnostics: compiled, level: checked.level)
        }
    }

    guard let dataType = DataType(rawValue: checked.dataType.rawValue) else {
        // NULL or unknown: nothing a field can hold
        let whole = formula.utf16.count
        let error = CalcDiagnostic(
            severity: .error, message: "The calculation always returns NULL.", from: 0, to: whole)
        return Analysis(diagnostics: [error], level: checked.level)
    }
    return Analysis(
        diagnostics: checked.diagnostics, level: checked.level,
        shape: FieldShape(level: checked.level, dataType: dataType))
}

/// "Line 2, column 5" for a UTF-16 offset in the formula, both 1-based
nonisolated public func lineAndColumn(_ source: String, at offset: Int) -> (line: Int, column: Int)
{
    var line = 1
    var lineStart = 0
    for (index, unit) in source.utf16.prefix(offset).enumerated() where unit == 0x0A {
        line += 1
        lineStart = index + 1
    }
    return (line, offset - lineStart + 1)
}

/// What is wrong with a name, or nil when it can be saved
nonisolated public func nameProblem(_ name: String, _ dataSource: DataSource, fieldId: Id? = nil)
    -> String?
{
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return "Give the calculation a name." }
    if trimmed.lowercased() == "parameters" { return "“Parameters” is a reserved name." }
    let taken = JSString(trimmed)
    if dataSource.fields.contains(where: { $0.name == taken && $0.id != fieldId }) {
        return "A field called “\(trimmed)” already exists."
    }
    return nil
}

/// "Calculation 1", "Calculation 2", ...: the first one that is free
nonisolated public func defaultCalcName(_ dataSource: DataSource) -> String {
    let taken = Set(dataSource.fields.map(\.name.string))
    var number = 1
    while taken.contains("Calculation \(number)") { number += 1 }
    return "Calculation \(number)"
}

/// The words the status line uses for a level: "Valid · aggregate float measure"
nonisolated func levelName(_ level: Level) -> String {
    switch level {
    case .constant: "constant"
    case .row: "row-level"
    case .aggregate: "aggregate"
    case .viewLod: "level of detail"
    case .tableCalc: "table calculation"
    }
}
