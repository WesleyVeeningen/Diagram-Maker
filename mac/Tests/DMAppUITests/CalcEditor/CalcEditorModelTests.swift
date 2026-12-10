import DMCalc
import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The editor's model with no view: typing, the completion keys, the status line and the error
/// list, driven the way the text view drives them
@MainActor @Suite struct CalcEditorModelTests {
    func model(_ fieldId: Id? = nil) throws -> CalcEditorModel {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        return try #require(
            CalcEditorModel(host: session, dataSourceId: "orders", fieldId: fieldId))
    }

    @Test func `a new calc starts on a free name with a hint`() throws {
        let model = try model()
        #expect(model.name == "Calculation 1")
        #expect(model.initialFocus == .name)
        #expect(model.title == "Create Calculated Field")
        #expect(model.status.tone == .idle)
        #expect(model.status.text == "Type a formula, like SUM([Profit]) / SUM([Sales])")
        #expect(!model.canSave)
        #expect(!model.isDirty)
    }

    @Test func `an edit starts in the formula with the caret at the end`() throws {
        let model = try model("margin")
        #expect(model.initialFocus == .formula)
        #expect(model.formula == "[Profit Ratio] * 100")
        #expect(model.selection == NSRange(location: 20, length: 0))
        #expect(model.status.text == "Valid · aggregate float measure")
    }

    @Test func `the status line reads like the web's`() throws {
        let model = try model()
        model.insert("SUM([Profit]) / SUM([Sales])")
        #expect(model.status == .init(tone: .good, text: "Valid · aggregate float measure"))
        model.setFormula("[Region]")
        #expect(model.status.text == "Valid · row-level string dimension")
        model.setFormula("SUM([Profit]) / [Sales] + [Nope]")
        #expect(model.status == .init(tone: .error, text: "2 problems"))
        #expect(!model.canSave)
    }

    // MARK: Completion

    @Test func `typing opens the list, the arrows move, Return accepts`() throws {
        let model = try model()
        model.insert("S")
        model.insert("U")
        let list = try #require(model.completion)
        #expect(list.items.first?.label == "SUM")
        #expect(model.activeItem?.label == "SUM")

        #expect(model.handle(.down))
        #expect(model.activeIndex == 1)
        #expect(model.handle(.up))
        #expect(model.handle(.up))
        #expect(model.activeIndex == list.items.count - 1, "up from the top wraps")
        #expect(model.handle(.down))

        #expect(model.handle(.accept))
        #expect(model.formula == "SUM(")
        #expect(model.selection == NSRange(location: 4, length: 0))
        #expect(model.completion == nil, "nothing to offer right after (")
    }

    @Test func `accepting a field inside brackets`() throws {
        let model = try model()
        model.insert("SUM([Pro")
        let profit = try #require(model.completion?.items.firstIndex { $0.label == "Profit" })
        while model.activeIndex != profit { model.handle(.down) }
        #expect(model.handle(.tab), "Tab accepts too")
        #expect(model.formula == "SUM([Profit]")
    }

    @Test func `Escape closes the list first and the sheet second`() throws {
        let model = try model()
        var closed = 0
        model.onClose = { closed += 1 }
        model.insert("SU")
        #expect(model.completion != nil)

        #expect(model.handle(.escape))
        #expect(model.completion == nil)
        #expect(closed == 0)

        #expect(model.handle(.escape))
        #expect(closed == 1)
    }

    @Test func `the complete key opens the list again`() throws {
        let model = try model()
        model.insert("SU")
        model.handle(.escape)
        #expect(model.handle(.complete))
        #expect(model.completion?.items.first?.label == "SUM")
    }

    @Test func `with no list the keys are the text view's`() throws {
        let model = try model()
        model.insert("1 + ")
        #expect(model.completion == nil)
        #expect(!model.handle(.up))
        #expect(!model.handle(.down))
        #expect(!model.handle(.accept), "Return makes a new line")
        #expect(!model.handle(.tab), "Tab moves to the next control")
    }

    @Test func `moving the caret closes the list`() throws {
        let model = try model()
        model.insert("SU")
        #expect(!model.handle(.caretMoved), "the caret still moves")
        #expect(model.completion == nil)
        model.selectionDidChange(NSRange(location: 1, length: 0))
        #expect(model.completion == nil, "and it stays closed until the next keystroke")
    }

    @Test func `a selection shows no list`() throws {
        let model = try model()
        model.insert("SU")
        model.selectionDidChange(NSRange(location: 0, length: 2))
        #expect(model.completion == nil)
    }

    @Test func `the calc being edited is never offered`() throws {
        let model = try model("margin")
        model.insert(" + [Mar")
        #expect(
            model.completion == nil
                || model.completion?.items.contains { $0.label == "Margin" } == false)
    }

    // MARK: Errors

    @Test func `an error selects its span`() throws {
        let model = try model()
        model.insert("SUM([Profit]) / [Sales]")
        let error = try #require(model.errors.first)
        model.show(error)
        #expect(model.selection == NSRange(location: 16, length: 7))
    }

    @Test func `a taken name stops the save and says so`() throws {
        let model = try model()
        model.insert("1")
        model.name = "Margin"
        #expect(model.nameError == "A field called “Margin” already exists.")
        #expect(!model.canSave)
        #expect(!model.save())
    }
}
