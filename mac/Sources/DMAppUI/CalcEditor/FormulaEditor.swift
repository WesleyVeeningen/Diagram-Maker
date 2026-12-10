import AppKit
import DMCalc
import DMCore
import SwiftUI

// The formula box: an NSTextView on TextKit 2, wrapped for SwiftUI (architecture §9). `TextEditor`
// has no ranges, colours or completion, so this is AppKit. The text view keeps everything native
// (selection, typing undo, input methods, VoiceOver, services) and hands the model the keys it
// cares about first: the arrows and Return while the list is open, Escape, ⌃Space and ⌥⎋.
//
// Colours are the lexer's tokens, applied as text attributes with appearance-aware colours, so the
// same storage is right in light and dark. Errors get a dotted underline over their UTF-16 range
// and carry their message as a tooltip. Nothing here animates: every change follows a key press.

/// The formula editor as a SwiftUI view. The model is the single source of truth for everything but
/// the characters, which the text view owns while it exists.
struct FormulaEditor: NSViewRepresentable {
    let model: CalcEditorModel

    func makeCoordinator() -> FormulaEditorCoordinator {
        FormulaEditorCoordinator(model: model)
    }

    func makeNSView(context: Context) -> FormulaEditorContainer {
        let container = FormulaEditorContainer()
        context.coordinator.install(in: container)
        return container
    }

    func updateNSView(_ container: FormulaEditorContainer, context: Context) {
        // Colours depend on the diagnostics, which only change with the text
    }
}

/// A flipped container, so the caret's rectangle converts straight into SwiftUI's top-left
/// coordinates for the completion list
final class FormulaEditorContainer: NSView {
    let scrollView = NSScrollView()
    weak var coordinator: FormulaEditorCoordinator?

    override var isFlipped: Bool { true }

    override func layout() {
        super.layout()
        scrollView.frame = bounds
        if let textView = scrollView.documentView {
            textView.frame.size.width = scrollView.contentSize.width
        }
        coordinator?.placeList()
    }
}

/// The text view. Only what NSTextView can't tell its delegate lives here: ⌃Space, clicks and
/// focus.
final class FormulaTextView: NSTextView {
    weak var model: CalcEditorModel?
    private var focusedOnce = false

    override func keyDown(with event: NSEvent) {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if modifiers == .control, event.charactersIgnoringModifiers == " " {
            model?.handle(.complete)
            return
        }
        super.keyDown(with: event)
    }

    override func mouseDown(with event: NSEvent) {
        model?.dismissCompletion()
        super.mouseDown(with: event)
    }

    override func becomeFirstResponder() -> Bool {
        let became = super.becomeFirstResponder()
        if became { model?.isFormulaFocused = true }
        return became
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned {
            model?.isFormulaFocused = false
            model?.dismissCompletion()
        }
        return resigned
    }

    /// An edit starts in the formula, with the caret at the end
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, !focusedOnce, model?.initialFocus == .formula else { return }
        focusedOnce = true
        window.makeFirstResponder(self)
    }
}

final class FormulaEditorCoordinator: NSObject, NSTextViewDelegate, FormulaTextEditing {
    let model: CalcEditorModel
    private(set) weak var textView: FormulaTextView?
    /// Typing undo stays inside the editor. The document's undo manager only ever sees the one
    /// step a save makes.
    private let undoManager = UndoManager()

    /// Width of the list, so it can be kept inside the box
    static let listWidth: CGFloat = 320
    /// From the list's left edge to its labels: padding, the kind badge and the gap after it
    static let labelInset: CGFloat = 4 + 8 + 16 + 8

    init(model: CalcEditorModel) {
        self.model = model
    }

    func install(in container: FormulaEditorContainer) {
        let scrollView = container.scrollView
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.frame = container.bounds

        let textView = FormulaTextView(usingTextLayoutManager: true)
        textView.model = model
        textView.delegate = self
        textView.drawsBackground = false
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.usesFindBar = false
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticSpellingCorrectionEnabled = false
        textView.isAutomaticTextCompletionEnabled = false
        textView.isContinuousSpellCheckingEnabled = false
        textView.isGrammarCheckingEnabled = false
        textView.smartInsertDeleteEnabled = false
        textView.textContainerInset = NSSize(width: 4, height: 6)
        textView.insertionPointColor = Theme.nsColor(\.accentStrong)
        textView.selectedTextAttributes = [.backgroundColor: NSColor.selectedTextBackgroundColor]
        textView.font = FormulaStyle.font
        textView.typingAttributes = FormulaStyle.base
        textView.minSize = .zero
        textView.maxSize = NSSize(
            width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.setAccessibilityLabel("Formula")

        textView.string = model.formula
        textView.setSelectedRange(model.selection)
        scrollView.documentView = textView
        container.addSubview(scrollView)
        container.coordinator = self

        self.textView = textView
        model.textEditor = self
        restyle()
    }

    // MARK: FormulaTextEditing

    func replaceCharacters(in range: NSRange, with text: String) {
        // Through the text system, so the delegate hears of it, and as its own undo step: typing
        // before and after it doesn't fold into it
        guard let textView else { return }
        textView.breakUndoCoalescing()
        textView.insertText(text, replacementRange: range)
        textView.breakUndoCoalescing()
    }

    func select(_ range: NSRange) {
        guard let textView else { return }
        textView.setSelectedRange(range)
        textView.scrollRangeToVisible(range)
        if textView.window?.firstResponder !== textView {
            textView.window?.makeFirstResponder(textView)
        }
    }

    // MARK: NSTextViewDelegate

    func textDidChange(_ notification: Notification) {
        guard let textView else { return }
        model.textDidChange(textView.string, selection: textView.selectedRange())
        restyle()
        placeList()
    }

    func textViewDidChangeSelection(_ notification: Notification) {
        guard let textView else { return }
        model.selectionDidChange(textView.selectedRange())
        placeList()
    }

    func undoManager(for view: NSTextView) -> UndoManager? {
        undoManager
    }

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(NSResponder.moveUp(_:)):
            return model.handle(.up)
        case #selector(NSResponder.moveDown(_:)):
            return model.handle(.down)
        case #selector(NSResponder.insertNewline(_:)):
            return model.handle(.accept)
        case #selector(NSResponder.insertTab(_:)):
            // Tab accepts a suggestion, else moves on: a formula has no use for tab characters
            if !model.handle(.tab) { textView.window?.selectNextKeyView(nil) }
            return true
        case #selector(NSResponder.insertBacktab(_:)):
            textView.window?.selectPreviousKeyView(nil)
            return true
        case #selector(NSResponder.cancelOperation(_:)):
            return model.handle(.escape)
        case #selector(NSResponder.complete(_:)):
            return model.handle(.complete)
        case #selector(NSResponder.moveLeft(_:)), #selector(NSResponder.moveRight(_:)),
            #selector(NSResponder.moveWordLeft(_:)), #selector(NSResponder.moveWordRight(_:)),
            #selector(NSResponder.moveToBeginningOfLine(_:)),
            #selector(NSResponder.moveToEndOfLine(_:)),
            #selector(NSResponder.moveToLeftEndOfLine(_:)),
            #selector(NSResponder.moveToRightEndOfLine(_:)),
            #selector(NSResponder.moveToBeginningOfDocument(_:)),
            #selector(NSResponder.moveToEndOfDocument(_:)),
            #selector(NSResponder.scrollPageUp(_:)), #selector(NSResponder.scrollPageDown(_:)),
            #selector(NSResponder.pageUp(_:)), #selector(NSResponder.pageDown(_:)):
            return model.handle(.caretMoved)
        default:
            return false
        }
    }

    // MARK: Colours and underlines

    /// Colours every token and underlines every error. Attribute changes are not text changes, so
    /// they add no undo step and don't call back into the delegate.
    func restyle() {
        guard let textView, let storage = textView.textStorage,
            storage.string == model.formula
        else { return }
        let length = storage.length
        storage.beginEditing()
        storage.setAttributes(FormulaStyle.base, range: NSRange(location: 0, length: length))
        for segment in highlight(model.formula, model.analysis.diagnostics)
        where segment.to > segment.from {
            storage.addAttributes(FormulaStyle.attributes(segment.kind), range: segment.range)
        }
        for error in model.errors {
            guard let range = FormulaStyle.underlineRange(error, length: length) else { continue }
            storage.addAttributes(
                [
                    .underlineStyle: NSUnderlineStyle([.thick, .patternDot]).rawValue,
                    .underlineColor: Theme.nsColor(\.statusCritical),
                    .toolTip: error.message,
                ], range: range)
        }
        storage.endEditing()
        textView.typingAttributes = FormulaStyle.base
    }

    // MARK: The list's place

    /// Puts the list under the word it completes, with its labels lined up with the word
    func placeList() {
        guard let textView, let container = textView.enclosingScrollView?.superview else { return }
        let location = model.completion?.from ?? model.selection.location
        guard let rect = caretRect(at: location, in: textView) else { return }
        let inContainer = textView.convert(rect, to: container)
        let maxX = max(0, container.bounds.width - Self.listWidth)
        let x = min(max(0, inContainer.minX - Self.labelInset), maxX)
        let anchor = CGPoint(x: x.rounded(), y: (inContainer.maxY + 4).rounded())
        if anchor != model.completionAnchor { model.completionAnchor = anchor }
    }

    /// The caret's rectangle at a UTF-16 offset, in the text view's coordinates
    private func caretRect(at offset: Int, in textView: NSTextView) -> CGRect? {
        guard let layoutManager = textView.textLayoutManager,
            let content = layoutManager.textContentManager
        else { return nil }
        let document = layoutManager.documentRange
        layoutManager.ensureLayout(for: document)
        guard let location = content.location(document.location, offsetBy: offset),
            let range = NSTextRange(location: location, end: location)
        else { return nil }
        var found: CGRect?
        layoutManager.enumerateTextSegments(in: range, type: .standard, options: []) {
            _, frame, _, _ in
            found = frame
            return false
        }
        let origin = textView.textContainerOrigin
        let lineHeight = FormulaStyle.lineHeight
        let rect = found ?? CGRect(x: 0, y: 0, width: 0, height: lineHeight)
        return CGRect(
            x: rect.minX + origin.x, y: rect.minY + origin.y, width: rect.width,
            height: max(rect.height, lineHeight))
    }
}

/// The formula's type: SF Mono at the body size, a little air between lines
enum FormulaStyle {
    static let font = NSFont.monospacedSystemFont(ofSize: Tokens.FontSize.md, weight: .regular)
    static let keywordFont = NSFont.monospacedSystemFont(
        ofSize: Tokens.FontSize.md, weight: .semibold)

    static let paragraph: NSParagraphStyle = {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 3
        return style
    }()

    static var lineHeight: CGFloat {
        ceil(font.ascender - font.descender + font.leading) + paragraph.lineSpacing
    }

    static var base: [NSAttributedString.Key: Any] {
        [.font: font, .foregroundColor: Theme.nsColor(\.ink1), .paragraphStyle: paragraph]
    }

    static func attributes(_ kind: HighlightSegment.Kind) -> [NSAttributedString.Key: Any] {
        var attributes: [NSAttributedString.Key: Any] = [
            .foregroundColor: Theme.nsColor(color(kind))
        ]
        if kind == .keyword { attributes[.font] = keywordFont }
        return attributes
    }

    /// The web's token colours (calc-editor.css)
    static func color(_ kind: HighlightSegment.Kind) -> KeyPath<Palette, HexColor> {
        switch kind {
        case .plain: \.ink1
        case .comment: \.ink3
        case .number, .date: \.statusSerious
        case .string: \.statusGood
        case .field, .parameter: \.pillContinuousInk
        case .function: \.accentStrong
        case .keyword: \.accentInk
        case .operator, .punctuation: \.ink2
        }
    }

    /// The characters an error underlines. An error with no width, like "expected an expression"
    /// at the very end, underlines the character before it so it can still be seen.
    static func underlineRange(_ error: CalcDiagnostic, length: Int) -> NSRange? {
        guard length > 0 else { return nil }
        let from = min(max(error.from, 0), length)
        let to = min(max(error.to, from), length)
        if to > from { return NSRange(location: from, length: to - from) }
        let start = from == length ? from - 1 : from
        return NSRange(location: start, length: 1)
    }
}

extension Theme {
    /// A token as an appearance-aware AppKit colour, for attributed text
    static func nsColor(_ key: KeyPath<Palette, HexColor>) -> NSColor {
        .token(light: Tokens.light[keyPath: key], dark: Tokens.dark[keyPath: key])
    }
}
