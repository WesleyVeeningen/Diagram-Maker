import DMCalc
import DMCore
import DMSpec
import Foundation

// What the formula editor offers at the caret (port of src/ui/calc-editor/complete.ts):
// - after an unclosed [ : field names, or parameter names after [Parameters].[
// - after a word: functions from the catalog, then fields, then keywords
// Nothing inside a string or a comment. Pure and in UTF-16 offsets, like NSTextView's ranges, so
// the tests run it without a view.

nonisolated public struct Completion: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case function, field, parameter, keyword
    }

    public var kind: Kind
    public var label: String
    /// Text that replaces `from..<to`
    public var insert: String
    /// The field's type, or the function's signatures joined
    public var detail: String
    /// A function's signatures, one per overload
    public var signatures: [String] = []
    /// A function's documentation
    public var description: String?
    /// A function's example: "ABS(-7) = 7"
    public var example: String?
}

nonisolated public struct CompletionList: Hashable, Sendable {
    /// UTF-16 range the accepted item replaces
    public var from: Int
    public var to: Int
    public var items: [Completion]

    public var range: NSRange { NSRange(location: from, length: to - from) }
}

nonisolated public struct CompletionEnv: Sendable {
    public var fields: [Field]
    public var parameters: [Parameter]
    /// The calc being edited, which can't refer to itself
    public var fieldId: Id?

    public init(fields: [Field], parameters: [Parameter], fieldId: Id? = nil) {
        self.fields = fields
        self.parameters = parameters
        self.fieldId = fieldId
    }
}

nonisolated private let maxItems = 40

/// Keywords worth suggesting while typing. TRUE, FALSE and NULL are short and rare.
nonisolated private let suggestedKeywords = calcKeywords.subtracting(["TRUE", "FALSE", "NULL"])
    .sorted()

/// `[` and `]` inside a field name are written as `]]`
nonisolated func bracketed(_ name: String) -> String {
    "[\(name.replacingOccurrences(of: "]", with: "]]"))]"
}

nonisolated private enum CaretContext {
    case code, string, comment, field
}

nonisolated private let slash: UInt16 = 0x2F
nonisolated private let star: UInt16 = 0x2A
nonisolated private let newline: UInt16 = 0x0A
nonisolated private let openBracket: UInt16 = 0x5B
nonisolated private let closeBracket: UInt16 = 0x5D
nonisolated private let openParen: UInt16 = 0x28

/// Where the caret is: in code, a string, a comment or a field name. Scans from the start, so
/// quotes and brackets inside comments and strings don't confuse it.
nonisolated private func context(_ units: [UInt16], caret: Int) -> CaretContext {
    var state = CaretContext.code
    var quote: UInt16 = 0
    var index = 0
    func at(_ i: Int) -> UInt16? { i < units.count ? units[i] : nil }
    func find(_ needle: [UInt16], from start: Int) -> Int? {
        guard needle.count <= units.count else { return nil }
        var i = start
        while i + needle.count <= units.count {
            if Array(units[i..<i + needle.count]) == needle { return i }
            i += 1
        }
        return nil
    }
    while index < caret {
        let unit = units[index]
        switch state {
        case .code:
            if unit == 0x27 || unit == 0x22 {
                state = .string
                quote = unit
            } else if unit == slash && at(index + 1) == slash {
                guard let end = find([newline], from: index), end < caret else { return .comment }
                index = end
            } else if unit == slash && at(index + 1) == star {
                guard let end = find([star, slash], from: index + 2), end + 2 <= caret else {
                    return .comment
                }
                index = end + 1
            } else if unit == openBracket {
                state = .field
            }
        case .string:
            if unit == quote {
                if at(index + 1) == quote && index + 1 < caret {
                    index += 1
                } else {
                    state = .code
                }
            }
        case .field:
            if unit == closeBracket {
                if at(index + 1) == closeBracket && index + 1 < caret {
                    index += 1
                } else {
                    state = .code
                }
            }
        case .comment:
            break
        }
        index += 1
    }
    return state
}

/// Prefix matches first, then matches anywhere in the name, each group in its own order
nonisolated private func rank<T>(_ items: [T], _ name: (T) -> String, _ typed: String) -> [T] {
    let lower = typed.lowercased()
    var starts: [T] = []
    var contains: [T] = []
    for item in items {
        let itemName = name(item).lowercased()
        if itemName.hasPrefix(lower) {
            starts.append(item)
        } else if lower.isEmpty || itemName.contains(lower) {
            contains.append(item)
        }
    }
    return starts + contains
}

nonisolated private func fieldItems(_ fields: [Field], _ typed: String, selfId: Id?) -> [Completion]
{
    let visible = fields.filter { $0.base.hidden != true && $0.id != selfId }
    return rank(visible, \.name.string, typed).map { field in
        let type = field.dataType.rawValue
        let detail: String
        if case .calc = field { detail = "calc · \(type)" } else { detail = type }
        return Completion(
            kind: .field, label: field.name.string, insert: bracketed(field.name.string),
            detail: detail)
    }
}

nonisolated private func isWordUnit(_ unit: UInt16) -> Bool {
    (unit >= 0x30 && unit <= 0x39) || (unit >= 0x41 && unit <= 0x5A)
        || (unit >= 0x61 && unit <= 0x7A) || unit == 0x5F
}

nonisolated private func isWordStart(_ unit: UInt16) -> Bool {
    isWordUnit(unit) && !(unit >= 0x30 && unit <= 0x39)
}

/// `/(?<![\w.#])[A-Za-z_]\w*$/` on the text before the caret: the word being typed, not a number
/// and not the end of a date literal or a qualified name
nonisolated private func wordStart(_ units: [UInt16], caret: Int) -> Int? {
    var start = caret
    while start > 0 && isWordUnit(units[start - 1]) { start -= 1 }
    guard start < caret, isWordStart(units[start]) else { return nil }
    if start > 0 && (units[start - 1] == 0x2E || units[start - 1] == 0x23) { return nil }
    return start
}

nonisolated private func string(_ units: some Collection<UInt16>) -> String {
    String(decoding: units, as: UTF16.self)
}

nonisolated public func completions(
    in source: String, at caret: Int, _ env: CompletionEnv
) -> CompletionList? {
    let units = Array(source.utf16)
    let caret = min(max(caret, 0), units.count)
    let state = context(units, caret: caret)
    if state == .string || state == .comment { return nil }

    if state == .field {
        guard let open = units[..<caret].lastIndex(of: openBracket) else { return nil }
        let typed = string(units[(open + 1)..<caret]).replacingOccurrences(of: "]]", with: "]")
        // A ] right after the caret is replaced too, so accepting doesn't leave "]]"
        let closes =
            caret < units.count && units[caret] == closeBracket
            && (caret + 1 >= units.count || units[caret + 1] != closeBracket)
        let to = closes ? caret + 1 : caret
        let afterParameters = string(units[..<open]).lowercased().hasSuffix("[parameters].")
        var items: [Completion]
        if afterParameters {
            items = rank(env.parameters, \.name.string, typed).map { parameter in
                Completion(
                    kind: .parameter, label: parameter.name.string,
                    insert: bracketed(parameter.name.string),
                    detail: "parameter · \(parameter.dataType.rawValue)")
            }
        } else {
            items = fieldItems(env.fields, typed, selfId: env.fieldId)
            if !env.parameters.isEmpty && "parameters".hasPrefix(typed.lowercased()) {
                items.append(
                    Completion(
                        kind: .parameter, label: "Parameters", insert: "[Parameters].[",
                        detail: "parameters"))
            }
        }
        guard !items.isEmpty else { return nil }
        return CompletionList(from: open, to: to, items: Array(items.prefix(maxItems)))
    }

    guard let from = wordStart(units, caret: caret) else { return nil }
    let typed = string(units[from..<caret])
    let upper = typed.uppercased()

    let functions = completeFunction(typed).map { def in
        let signatures = def.signatures.map(\.label)
        return Completion(
            kind: .function, label: def.name, insert: "\(def.name)(",
            detail: signatures.joined(separator: "  "), signatures: signatures,
            description: def.description, example: def.example)
    }
    let fields = fieldItems(env.fields, typed, selfId: env.fieldId).filter {
        $0.label.lowercased().hasPrefix(typed.lowercased())
    }
    let keywords = suggestedKeywords.filter { $0.hasPrefix(upper) && $0 != upper }.map {
        Completion(kind: .keyword, label: $0, insert: $0, detail: "keyword")
    }
    let items = functions + fields + keywords
    guard !items.isEmpty else { return nil }
    return CompletionList(from: from, to: caret, items: Array(items.prefix(maxItems)))
}

/// What accepting a completion does to the formula: the UTF-16 range to replace, the text that
/// goes there, and where the caret lands afterwards
nonisolated public struct CompletionEdit: Hashable, Sendable {
    public var range: NSRange
    public var replacement: String
    public var caret: Int

    /// The formula after the edit
    public func applied(to source: String) -> String {
        (source as NSString).replacingCharacters(in: range, with: replacement)
    }
}

nonisolated public func completionEdit(
    _ source: String, _ list: CompletionList, _ item: Completion
) -> CompletionEdit {
    let units = Array(source.utf16)
    // Don't add a second ( when one is already there; step over it instead
    let reuseParen =
        item.insert.hasSuffix("(") && list.to < units.count && units[list.to] == openParen
    let insert = reuseParen ? String(item.insert.dropLast()) : item.insert
    let length = insert.utf16.count
    return CompletionEdit(
        range: list.range, replacement: insert, caret: list.from + length + (reuseParen ? 1 : 0))
}

/// The formula after accepting a completion, and where the caret goes
nonisolated public func applyCompletion(
    _ source: String, _ list: CompletionList, _ item: Completion
) -> (text: String, caret: Int) {
    let edit = completionEdit(source, list, item)
    return (edit.applied(to: source), edit.caret)
}
