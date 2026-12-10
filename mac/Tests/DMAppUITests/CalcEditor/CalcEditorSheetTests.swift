import AppKit
import DMCore
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// The sheet drawn offscreen, light and dark, and the real text view driven in a window that is
/// never shown
@MainActor @Suite(.serialized) struct CalcEditorSheetTests {
    nonisolated static let themes: [(String, NSAppearance.Name)] = [
        ("light", .aqua), ("dark", .darkAqua),
    ]

    // MARK: Snapshots

    /// A new calc halfway through its formula: colours, the list and SUM's documentation
    @Test(arguments: themes)
    func `the sheet with completion open`(theme: String, appearance: NSAppearance.Name) throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        model.name = "Return Rate"
        model.insert("// Share of profit\nSUM([Profit]) / SU")
        #expect(model.completion?.items.first?.label == "SUM")

        let bitmap = try Snapshot.render(
            CalcEditorSheet(model: model), size: CalcEditorSheet.size, appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "calc-editor-completion-\(theme)")
    }

    /// Editing a calc into an error: the underline, the error list, the dependent it would break
    @Test(arguments: themes)
    func `the sheet with an error`(theme: String, appearance: NSAppearance.Name) throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(
            CalcEditorModel(host: session, dataSourceId: "orders", fieldId: "profit_ratio"))
        model.setFormula("SUM([Profit]) / [Sales]")
        #expect(model.status.text == "1 problem")

        let bitmap = try Snapshot.render(
            CalcEditorSheet(model: model), size: CalcEditorSheet.size, appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "calc-editor-error-\(theme)")
    }

    // MARK: The text view

    /// The formula editor in a borderless window that is never shown
    func mounted(_ model: CalcEditorModel) throws -> (
        NSWindow, FormulaEditorCoordinator, FormulaTextView
    ) {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let coordinator = FormulaEditorCoordinator(model: model)
        let container = FormulaEditorContainer(frame: CGRect(x: 0, y: 0, width: 500, height: 150))
        coordinator.install(in: container)
        let window = NSWindow(
            contentRect: container.frame, styleMask: [.borderless], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = container
        container.layoutSubtreeIfNeeded()
        let textView = try #require(coordinator.textView)
        window.makeFirstResponder(textView)
        #expect(!window.isVisible)
        return (window, coordinator, textView)
    }

    @Test func `typing colours the tokens and underlines the error`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        let (window, _, textView) = try mounted(model)
        defer { window.close() }

        textView.insertText("SUM([Profit]) / [Sales]", replacementRange: textView.selectedRange())
        #expect(model.formula == "SUM([Profit]) / [Sales]")
        let storage = try #require(textView.textStorage)

        let function = try #require(
            storage.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
        let field = try #require(
            storage.attribute(.foregroundColor, at: 5, effectiveRange: nil) as? NSColor)
        #expect(srgb(function) == srgb(Tokens.light.accentStrong))
        #expect(srgb(field) == srgb(Tokens.light.pillContinuousInk))
        var functionRange = NSRange()
        _ = storage.attribute(.foregroundColor, at: 0, effectiveRange: &functionRange)
        #expect(functionRange == NSRange(location: 0, length: 3), "SUM is one colour run")

        // [Sales] is the row-level side of the mix: underlined, with the message as a tooltip
        #expect(storage.attribute(.underlineStyle, at: 18, effectiveRange: nil) != nil)
        #expect(
            storage.attribute(.toolTip, at: 18, effectiveRange: nil) as? String
                == model.errors.first?.message)
        #expect(storage.attribute(.underlineStyle, at: 2, effectiveRange: nil) == nil)
    }

    @Test func `the keys reach the model through the text view`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        var closed = false
        model.onClose = { closed = true }
        let (window, _, textView) = try mounted(model)
        defer { window.close() }

        textView.insertText("su", replacementRange: textView.selectedRange())
        // Undo groups by event: let the typing's group close the way a key press would
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
        #expect(model.completion?.items.first?.label == "SUM")
        textView.doCommand(by: #selector(NSResponder.moveDown(_:)))
        #expect(model.activeIndex == 1)
        textView.doCommand(by: #selector(NSResponder.moveUp(_:)))
        textView.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        #expect(textView.string == "SUM(")
        #expect(textView.selectedRange() == NSRange(location: 4, length: 0))
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))

        // Typing undo stays in the editor, one step for the completion
        textView.undoManager?.undo()
        #expect(textView.string == "su")

        textView.doCommand(by: #selector(NSResponder.complete(_:)))
        #expect(model.completion != nil)
        textView.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        #expect(model.completion == nil && !closed)
        textView.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        #expect(closed)
    }

    @Test func `a click on an error selects it in the text view`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        let (window, _, textView) = try mounted(model)
        defer { window.close() }
        textView.insertText("SUM([Profit]) / [Sales]", replacementRange: textView.selectedRange())
        model.show(try #require(model.errors.first))
        #expect(textView.selectedRange() == NSRange(location: 16, length: 7))
    }

    @Test func `the list sits under the word it completes`() throws {
        let (session, _) = CalcFixtures.session(try CalcFixtures.withCalcs())
        let model = try #require(CalcEditorModel(host: session, dataSourceId: "orders"))
        let (window, _, textView) = try mounted(model)
        defer { window.close() }
        textView.insertText("SUM([Profit]) / SU", replacementRange: textView.selectedRange())
        let anchor = model.completionAnchor
        #expect(anchor.y > FormulaStyle.lineHeight, "below the first line")
        #expect(anchor.x > 0, "moved right with the word")
    }

    /// A colour as 0-255 sRGB channels, resolved in the light appearance
    func srgb(_ color: NSColor) -> [Int] {
        var channels: [Int] = []
        NSAppearance(named: .aqua)?.performAsCurrentDrawingAppearance {
            guard let rgb = color.usingColorSpace(.sRGB) else { return }
            channels = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent].map {
                Int(($0 * 255).rounded())
            }
        }
        return channels
    }

    func srgb(_ hex: HexColor) -> [Int] {
        let (red, green, blue) = hex.components
        return [red, green, blue].map { Int(($0 * 255).rounded()) }
    }
}
