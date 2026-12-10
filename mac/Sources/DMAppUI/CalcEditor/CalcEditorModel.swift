import DMCalc
import DMCore
import DMSpec
import Foundation
import Observation

/// What the model asks of the text view. The view does every text change itself, through
/// `insertText(_:replacementRange:)`, so typing undo inside the editor keeps working; with no
/// view (the tests) the model changes its own copy of the text.
@MainActor
protocol FormulaTextEditing: AnyObject {
    func replaceCharacters(in range: NSRange, with text: String)
    func select(_ range: NSRange)
}

/// The keys the formula editor gives the model first. Anything the model doesn't take goes to the
/// text view as usual.
public enum EditorKey: Hashable, Sendable {
    case up, down
    /// Return
    case accept
    case tab
    case escape
    /// ⌃Space, ⌥⎋ or F5
    case complete
    /// Left, right, Home, End, Page Up, Page Down: the list closes, the caret moves
    case caretMoved
}

/// The calculated field editor without its view (port of CalcEditorDialog's state and
/// FormulaEditor's keyboard handling). The sheet and the text view drive it; the tests drive it
/// the same way, with no window.
@Observable
public final class CalcEditorModel {
    public enum Focus: Hashable, Sendable {
        case name, formula
    }

    public struct Status: Hashable, Sendable {
        public enum Tone: Hashable, Sendable {
            case idle, good, error
        }

        public var tone: Tone
        public var text: String
    }

    public let dataSourceId: Id
    /// The calc being edited; nil while creating one
    public let fieldId: Id?
    /// A new calc starts on its name, an edit in the formula
    public let initialFocus: Focus

    public var name: String {
        didSet { if name != oldValue { saveError = nil } }
    }

    public private(set) var formula: String
    /// The selection in UTF-16 units, like NSTextView's
    public private(set) var selection: NSRange
    public private(set) var analysis = Analysis()
    /// The open completion list, nil when none shows
    public private(set) var completion: CompletionList?
    public private(set) var activeIndex = 0
    /// Why the last save was refused
    public private(set) var saveError: String?
    /// The calcs that use this one, as they would be after saving
    public private(set) var dependents: [DependentCheck] = []
    /// Where the completion list's top-left corner goes, in the formula box's coordinates. The
    /// text view sets it from the caret.
    public internal(set) var completionAnchor: CGPoint = .zero
    /// The formula box has the keyboard: its border shows the focus ring
    public internal(set) var isFormulaFocused = false

    @ObservationIgnored let host: any CalcEditorHost
    @ObservationIgnored weak var textEditor: (any FormulaTextEditing)?
    /// The sheet closes itself: Cancel, Escape, a save that worked
    @ObservationIgnored public var onClose: (() -> Void)?
    @ObservationIgnored private let compile: (@Sendable (String) -> [CalcDiagnostic])?
    @ObservationIgnored private let initialName: String
    @ObservationIgnored private let initialFormula: String
    @ObservationIgnored private let hasDependents: Bool
    @ObservationIgnored private var completionWanted = false

    /// Nil when the data source or the calc doesn't exist
    public init?(
        host: any CalcEditorHost, dataSourceId: Id, fieldId: Id? = nil,
        compile: (@Sendable (String) -> [CalcDiagnostic])? = nil
    ) {
        guard let dataSource = findDataSource(host.workbook, dataSourceId) else { return nil }
        var formula = ""
        if let fieldId {
            guard let field = findField(dataSource, fieldId), case .calc(let calc) = field else {
                return nil
            }
            formula = calc.formula.string
            initialName = field.name.string
        } else {
            initialName = defaultCalcName(dataSource)
        }
        self.host = host
        self.dataSourceId = dataSourceId
        self.fieldId = fieldId
        self.compile = compile
        self.initialFocus = fieldId == nil ? .name : .formula
        self.initialFormula = formula
        self.name = initialName
        self.formula = formula
        self.selection = NSRange(location: formula.utf16.count, length: 0)
        self.hasDependents =
            fieldId.map {
                !CalcEdits.dependents(of: $0, in: dataSource, host.workbook.parameters).isEmpty
            } ?? false
        reanalyze()
    }

    // MARK: Derived state

    public var isEditing: Bool { fieldId != nil }

    public var title: String { isEditing ? "Edit Calculated Field" : "Create Calculated Field" }

    public var dataSource: DataSource? { findDataSource(host.workbook, dataSourceId) }

    public var nameError: String? {
        guard let dataSource else { return "The data source is gone." }
        return nameProblem(name, dataSource, fieldId: fieldId)
    }

    public var errors: [CalcDiagnostic] { analysis.errors }

    public var canSave: Bool { nameError == nil && analysis.shape != nil }

    public var isDirty: Bool { name != initialName || formula != initialFormula }

    /// The footer's line: "Valid · aggregate float measure"
    public var status: Status {
        if isBlank(formula) {
            return Status(tone: .idle, text: "Type a formula, like SUM([Profit]) / SUM([Sales])")
        }
        let count = errors.count
        if count > 0 {
            return Status(tone: .error, text: count == 1 ? "1 problem" : "\(count) problems")
        }
        guard let shape = analysis.shape else { return Status(tone: .idle, text: "") }
        let level = levelName(analysis.level ?? .row)
        return Status(
            tone: .good, text: "Valid · \(level) \(shape.dataType.rawValue) \(shape.role.rawValue)")
    }

    public var activeItem: Completion? {
        guard let completion, completion.items.indices.contains(activeIndex) else { return nil }
        return completion.items[activeIndex]
    }

    // MARK: From the text view

    /// The text changed by typing, pasting, undo or a completion
    public func textDidChange(_ text: String, selection: NSRange) {
        formula = text
        self.selection = selection
        saveError = nil
        reanalyze()
        // While typing the list follows along
        completionWanted = true
        activeIndex = 0
        refreshCompletion()
    }

    public func selectionDidChange(_ selection: NSRange) {
        guard selection != self.selection else { return }
        self.selection = selection
        refreshCompletion()
    }

    /// A key the editor offers first. True when the model used it.
    @discardableResult
    public func handle(_ key: EditorKey) -> Bool {
        switch key {
        case .complete:
            completionWanted = true
            activeIndex = 0
            refreshCompletion()
            return true
        case .escape:
            if completion != nil {
                dismissCompletion()
            } else {
                cancel()
            }
            return true
        case .up, .down:
            guard let completion, !completion.items.isEmpty else { return false }
            let step = key == .down ? 1 : -1
            activeIndex = (activeIndex + step + completion.items.count) % completion.items.count
            return true
        case .accept, .tab:
            guard let item = activeItem else { return false }
            accept(item)
            return true
        case .caretMoved:
            dismissCompletion()
            return false
        }
    }

    /// A click in the text, or the editor losing focus
    public func dismissCompletion() {
        completionWanted = false
        completion = nil
        activeIndex = 0
    }

    public func setActiveIndex(_ index: Int) {
        guard let completion, completion.items.indices.contains(index) else { return }
        activeIndex = index
    }

    public func accept(_ item: Completion) {
        guard let completion else { return }
        let edit = completionEdit(formula, completion, item)
        replace(edit.range, with: edit.replacement)
        select(NSRange(location: edit.caret, length: 0))
        // After [ the next thing is a name: keep offering
        completionWanted = item.insert.hasSuffix("[")
        activeIndex = 0
        refreshCompletion()
    }

    // MARK: Editing without a keyboard

    /// Types text at the selection, the way a key press would
    public func insert(_ text: String) {
        replace(selection, with: text)
    }

    /// Replaces the whole formula
    public func setFormula(_ text: String) {
        replace(NSRange(location: 0, length: formula.utf16.count), with: text)
    }

    /// Selects an error's span in the formula
    public func show(_ diagnostic: CalcDiagnostic) {
        dismissCompletion()
        select(diagnostic.nsRange)
    }

    public func select(_ range: NSRange) {
        let length = formula.utf16.count
        let location = min(max(range.location, 0), length)
        let clamped = NSRange(location: location, length: min(range.length, length - location))
        if let textEditor {
            textEditor.select(clamped)
        } else {
            selectionDidChange(clamped)
        }
    }

    private func replace(_ range: NSRange, with text: String) {
        if let textEditor {
            textEditor.replaceCharacters(in: range, with: text)
        } else {
            let after = (formula as NSString).replacingCharacters(in: range, with: text)
            let caret = range.location + text.utf16.count
            textDidChange(after, selection: NSRange(location: caret, length: 0))
        }
    }

    // MARK: Save and close

    /// Creates or edits the calc as one undo step and closes. False, with `saveError` set, when it
    /// can't be saved.
    @discardableResult
    public func save() -> Bool {
        guard canSave, let shape = analysis.shape else { return false }
        let draft = CalcDraft(name: name, formula: formula, shape: shape)
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let dataSourceId = dataSourceId
        let problem: String?
        if let fieldId {
            problem = host.perform(CalcEdits.editLabel(trimmed)) {
                try CalcEdits.edit($0, dataSourceId, fieldId, draft)
            }
        } else {
            problem = host.perform(CalcEdits.createLabel(trimmed)) {
                try CalcEdits.create($0, dataSourceId, draft)
            }
        }
        if let problem {
            saveError = problem
            return false
        }
        onClose?()
        return true
    }

    public func cancel() {
        dismissCompletion()
        onClose?()
    }

    // MARK: Checking

    private func reanalyze() {
        guard let dataSource else {
            analysis = Analysis()
            return
        }
        let env = AnalyzeEnv(
            dataSource: dataSource, parameters: host.workbook.parameters, fieldId: fieldId,
            compile: compile)
        analysis = analyzeFormula(formula, env)
        dependents = dependentsAfterSave()
    }

    /// The dependents as they would be with this formula. While the formula doesn't check they
    /// are listed as they are, without a verdict.
    private func dependentsAfterSave() -> [DependentCheck] {
        guard hasDependents, let fieldId, let dataSource else { return [] }
        if let shape = analysis.shape,
            let report = try? CalcEdits.editReport(
                host.workbook, dataSourceId, fieldId,
                CalcDraft(name: initialName, formula: formula, shape: shape))
        {
            return report.dependents
        }
        return CalcEdits.dependents(of: fieldId, in: dataSource, host.workbook.parameters).map {
            DependentCheck(id: $0.id, name: $0.name.string, problem: nil, reshaped: false)
        }
    }

    private func refreshCompletion() {
        guard completionWanted, selection.length == 0, let dataSource else {
            completion = nil
            return
        }
        let env = CompletionEnv(
            fields: dataSource.fields, parameters: host.workbook.parameters, fieldId: fieldId)
        completion = completions(in: formula, at: selection.location, env)
        if let completion, activeIndex >= completion.items.count { activeIndex = 0 }
    }
}
