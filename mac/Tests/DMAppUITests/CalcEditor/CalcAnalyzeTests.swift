import DMCalc
import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Port of src/ui/calc-editor/analyze.test.ts
@Suite struct CalcAnalyzeTests {
    let env = AnalyzeEnv(dataSource: ordersDataSource, parameters: [])

    func messages(_ formula: String) -> [String] {
        analyzeFormula(formula, env).diagnostics.map(\.message)
    }

    // MARK: fieldShape

    @Test func `an aggregate calc is an AGG measure`() {
        #expect(
            FieldShape(level: .aggregate, dataType: .float)
                == FieldShape(
                    dataType: .float, role: .measure, kind: .continuous, defaultAggregation: .agg))
    }

    @Test func `a row-level number is a SUM measure and anything else a dimension`() {
        let integer = FieldShape(level: .row, dataType: .integer)
        #expect(integer.role == .measure && integer.defaultAggregation == .sum)
        let string = FieldShape(level: .row, dataType: .string)
        #expect(string.role == .dimension && string.kind == .discrete)
        #expect(string.defaultAggregation == .countd)
        let date = FieldShape(level: .row, dataType: .date)
        #expect(date.role == .dimension && date.defaultAggregation == .max)
    }

    // MARK: analyzeFormula

    @Test func `works out the shape of a valid formula`() {
        let analysis = analyzeFormula("SUM([Profit]) / SUM([Sales])", env)
        #expect(analysis.diagnostics.isEmpty)
        #expect(analysis.level == .aggregate)
        #expect(analysis.shape?.dataType == .float)
        #expect(analysis.shape?.role == .measure)
        #expect(analysis.shape?.defaultAggregation == .agg)
    }

    @Test func `an empty formula is nothing to check`() {
        #expect(analyzeFormula("  ", env) == Analysis())
    }

    @Test func `checker errors come with their span and no shape`() {
        let formula = "SUM([Profit]) / [Sales]"
        let analysis = analyzeFormula(formula, env)
        #expect(analysis.shape == nil)
        #expect(
            analysis.diagnostics.first?.message
                == "Cannot mix aggregate and non-aggregate values in '/'.")
        // The row-level side is the one underlined, as UTF-16 offsets
        #expect(analysis.diagnostics.first?.nsRange == NSRange(location: 16, length: 7))
    }

    @Test func `unknown fields and syntax errors`() {
        #expect(messages("[Nope] + 1").joined(separator: " ").contains("Nope"))
        #expect(analyzeFormula("SUM([Sales]", env).shape == nil)
    }

    /// The web runs the SQL compiler here; on the Mac it comes in through `compile`
    @Test func `what a later stage does not support stops the save`() {
        let unsupported = CalcDiagnostic(
            severity: .error, message: "RUNNING_SUM is not supported yet.", from: 0, to: 11)
        var withCompiler = env
        withCompiler.compile = { _ in [unsupported] }
        let analysis = analyzeFormula("RUNNING_SUM(SUM([Sales]))", withCompiler)
        #expect(analysis.shape == nil)
        #expect(analysis.diagnostics == [unsupported])
        // A formula that doesn't check never reaches it
        #expect(analyzeFormula("SUM(", withCompiler).diagnostics != [unsupported])
    }

    @Test func `a formula that is always NULL is refused`() {
        #expect(messages("NULL") == ["The calculation always returns NULL."])
    }

    // MARK: Names

    @Test func `the first free default name`() throws {
        #expect(defaultCalcName(ordersDataSource) == "Calculation 1")
        let workbook = try CalcFixtures.add(
            CalcFixtures.blank(), id: "c1", name: "Calculation 1", formula: "1")
        #expect(
            defaultCalcName(try #require(findDataSource(workbook, "orders"))) == "Calculation 2")
    }

    @Test func `empty, reserved and taken names, but not the field's own`() {
        #expect(nameProblem("  ", ordersDataSource) == "Give the calculation a name.")
        #expect(nameProblem("parameters", ordersDataSource)?.contains("reserved") == true)
        #expect(nameProblem("Sales", ordersDataSource)?.contains("already exists") == true)
        #expect(nameProblem("Sales", ordersDataSource, fieldId: "sales") == nil)
        #expect(nameProblem("Profit Ratio", ordersDataSource) == nil)
    }

    @Test func `1-based line and column`() {
        #expect(lineAndColumn("a\nbc", at: 0) == (1, 1))
        #expect(lineAndColumn("a\nbc", at: 3) == (2, 2))
        // UTF-16, like the diagnostics: the emoji takes two units
        #expect(lineAndColumn("😀x", at: 2) == (1, 3))
    }

    // MARK: Commands

    @Test func `creates and then edits a calc`() throws {
        let shape = FieldShape(level: .aggregate, dataType: .float)
        let draft = CalcDraft(
            name: "Profit Ratio", formula: "SUM([Profit]) / SUM([Sales])", shape: shape)
        #expect(CalcEdits.createLabel(draft.name) == "Create Profit Ratio")
        let created = try CalcEdits.create(CalcFixtures.blank(), "orders", draft)
        let field = try #require(
            findDataSource(created, "orders")?.fields.first { $0.name == "Profit Ratio" })
        guard case .calc(let calc) = field else {
            Issue.record("not a calc")
            return
        }
        #expect(calc.formula.string == draft.formula)
        #expect(field.defaultAggregation == .agg)

        var renamed = draft
        renamed.name = "Margin"
        let edited = try CalcEdits.edit(created, "orders", field.id, renamed)
        #expect(CalcFixtures.field(edited, field.id)?.name == "Margin")
    }
}
