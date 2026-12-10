import DMCore
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Create, edit, rename and delete through a real session: each is one undo step, renames follow
/// into the formulas that name the calc, and dependents are re-checked
@MainActor @Suite struct CalcEditsTests {
    // MARK: Create and edit

    @Test func `creating a calc is one undo step`() throws {
        let (session, undo) = CalcFixtures.session(CalcFixtures.blank())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        var closed = false
        model.onClose = { closed = true }
        model.name = "Profit Ratio"
        model.insert("SUM([Profit]) / SUM([Sales])")

        #expect(model.save())
        #expect(closed)
        let field = try #require(
            findDataSource(session.workbook, "orders")?.fields.first { $0.name == "Profit Ratio" })
        #expect(field.defaultAggregation == .agg && field.role == .measure)
        #expect(undo.undoActionName == "Create Profit Ratio")

        undo.undo()
        #expect(CalcFixtures.field(session.workbook, field.id) == nil)
        #expect(!undo.canUndo)
        undo.redo()
        #expect(CalcFixtures.field(session.workbook, field.id) != nil)
    }

    @Test func `an edit re-shapes the calcs that read it, in the same undo step`() throws {
        let (session, undo) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(
            CalcEditorModel(host: session, dataSourceId: "orders", fieldId: "profit_ratio"))
        #expect(model.dependents.map(\.name) == ["Margin"])

        // Row level now, so Margin stops being an AGG measure and sums like any number
        model.setFormula("[Profit] / [Sales]")
        #expect(model.dependents.first?.problem == nil)
        #expect(model.save())

        #expect(CalcFixtures.field(session.workbook, "profit_ratio")?.defaultAggregation == .sum)
        #expect(CalcFixtures.field(session.workbook, "margin")?.defaultAggregation == .sum)
        #expect(undo.undoActionName == "Edit Profit Ratio")

        undo.undo()
        #expect(CalcFixtures.field(session.workbook, "margin")?.defaultAggregation == .agg)
        #expect(!undo.canUndo)
    }

    @Test func `a dependent the edit would break is shown, and kept as written`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(
            CalcEditorModel(host: session, dataSourceId: "orders", fieldId: "unit_price"))
        model.setFormula("\"each\"")
        let band = try #require(model.dependents.first { $0.id == "price_band" })
        #expect(band.problem != nil)

        let before = CalcFixtures.formula(session.workbook, "price_band")
        #expect(model.save())
        #expect(CalcFixtures.formula(session.workbook, "price_band") == before)
        #expect(CalcFixtures.field(session.workbook, "unit_price")?.dataType == .string)
    }

    @Test func `dependents are found through other calcs`() throws {
        var workbook = try CalcFixtures.withCalcs()
        workbook = try CalcFixtures.add(
            workbook, id: "margin_pct", name: "Margin Pct", formula: "STR([Margin]) + '%'")
        let dataSource = try #require(findDataSource(workbook, "orders"))
        let ids = CalcEdits.dependents(of: "profit_ratio", in: dataSource, []).map(\.id)
        #expect(ids == ["margin", "margin_pct"])
    }

    // MARK: Rename

    @Test func `a rename rewrites the formulas that name the field, as one undo step`() throws {
        let (session, undo) = CalcFixtures.session(try CalcFixtures.withCalcs())
        #expect(session.renameCalc("unit_price", in: "orders", to: "Price Each") == nil)

        #expect(CalcFixtures.field(session.workbook, "unit_price")?.name == "Price Each")
        // The reference changes, the comment does not
        #expect(
            CalcFixtures.formula(session.workbook, "price_band")
                == "IF [Price Each] > 100 THEN \"high\" // [Unit Price] in a comment\nELSE \"low\" END"
        )
        #expect(undo.undoActionName == "Rename Unit Price")

        undo.undo()
        #expect(CalcFixtures.field(session.workbook, "unit_price")?.name == "Unit Price")
        #expect(
            CalcFixtures.formula(session.workbook, "price_band")?.contains("[unit price]") == true)
    }

    @Test func `renaming in the editor follows into the formulas too`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(
            CalcEditorModel(host: session, dataSourceId: "orders", fieldId: "profit_ratio"))
        model.name = "Ratio"
        #expect(model.save())
        #expect(CalcFixtures.formula(session.workbook, "margin") == "[Ratio] * 100")
    }

    @Test func `a refused rename says why and changes nothing`() throws {
        let (session, undo) = CalcFixtures.session(try CalcFixtures.withCalcs())
        #expect(
            session.renameCalc("margin", in: "orders", to: "Sales")?.contains("already") == true)
        #expect(!undo.canUndo)
    }

    @Test func `only references to the field change, bare, qualified or in any case`() throws {
        let formula: JSString = "Sales + [sales] + [Orders].[Sales] + 'Sales' + [Sales Tax]"
        var dataSource = ordersDataSource
        dataSource.fields.append(
            .column(
                ColumnField(
                    base: FieldBase(
                        id: "tax", name: "Sales Tax", dataType: .float, role: .measure,
                        kind: .continuous, defaultAggregation: .sum), column: "tax")))
        let after = CalcEdits.rewritten(formula, naming: "sales", in: dataSource, as: "Re]venue")
        #expect(
            after.string
                == "[Re]]venue] + [Re]]venue] + [Orders].[Re]]venue] + 'Sales' + [Sales Tax]")
    }

    @Test func `a set's formula and a sheet's formula filter follow a rename`() throws {
        var workbook = try CalcFixtures.withCalcs()
        workbook.sheets[0].filters.append(
            Filter(
                id: "f1", field: "unit_price", stage: .dimension,
                condition: .formula(FormulaCondition(formula: "[Unit Price] > 5"))))
        let renamed = try CalcEdits.rename(workbook, "orders", "unit_price", "Each")
        guard case .formula(let condition) = renamed.sheets[0].filters[0].condition else {
            Issue.record("the filter lost its formula")
            return
        }
        #expect(condition.formula == "[Each] > 5")
    }

    // MARK: Delete

    @Test func `deleting a calc takes it off the sheets, as one undo step`() throws {
        var workbook = try CalcFixtures.withCalcs()
        workbook = try addFieldToShelf(workbook, "s1", "margin", .shelf(.rows), NewPill())
        let (session, undo) = CalcFixtures.session(workbook)

        #expect(session.deleteCalc("margin", in: "orders") == nil)
        #expect(CalcFixtures.field(session.workbook, "margin") == nil)
        #expect(session.workbook.sheets[0].rows.isEmpty)
        #expect(validate(session.workbook).filter { $0.severity == .error }.isEmpty)
        #expect(undo.undoActionName == "Delete Margin")

        undo.undo()
        #expect(CalcFixtures.field(session.workbook, "margin") != nil)
        #expect(session.workbook.sheets[0].rows.count == 1)
    }

    @Test func `a calc another calc reads is not deleted`() throws {
        let (session, undo) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let problem = session.deleteCalc("profit_ratio", in: "orders")
        #expect(problem == "“Margin” uses “Profit Ratio”. Change or delete it first.")
        #expect(CalcFixtures.field(session.workbook, "profit_ratio") != nil)
        #expect(!undo.canUndo)
    }

    @Test func `only calcs are deleted here`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        #expect(session.deleteCalc("sales", in: "orders") != nil)
    }
}
