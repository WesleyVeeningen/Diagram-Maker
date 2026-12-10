import DMCore

// Turns formula text into tokens (port of src/calc/lexer.ts). Rules from
// docs/recon/calculations.md §1.1: case-insensitive keywords, `[field]` names with `]]` as an
// escaped `]`, strings in `'` or `"` with a doubled quote as escape, `#date#` literals, and
// `//` line and `/* block */` comments.
//
// Everything works on UTF-16 code units, like the JavaScript it is ported from, so a token's
// `from` and `to` are the same numbers the web writes.

public enum TokenType: String, Hashable, Sendable {
    case number, string, field, date, identifier, keyword, `operator`, punctuation, end
}

public struct Token: Hashable, Sendable {
    public var type: TokenType
    public var from: Int
    public var to: Int
    /// The source text of the token
    public var text: JSString
    /// Unescaped value: the string contents, the field name, the date text, or the upper case
    /// keyword
    public var value: JSString

    public var span: Span { Span(from: from, to: to) }
}

public let calcKeywords: Set<String> = [
    "IF", "THEN", "ELSEIF", "ELSE", "END", "CASE", "WHEN", "AND", "OR", "NOT", "IN", "TRUE",
    "FALSE", "NULL", "FIXED", "INCLUDE", "EXCLUDE",
]

/// A lexing or parsing error. `parse` turns it into a diagnostic.
public struct CalcSyntaxError: Error, Hashable, Sendable {
    public var message: String
    public var from: Int
    public var to: Int

    init(_ message: String, from: Int, to: Int) {
        self.message = message
        self.from = from
        self.to = to
    }
}

/// `/\s/` on one code unit: the characters JavaScript counts as white space
func isCalcWhitespace(_ unit: UInt16) -> Bool {
    switch unit {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000,
        0xFEFF:
        true
    default:
        false
    }
}

private func isDigit(_ unit: UInt16?) -> Bool {
    guard let unit else { return false }
    return unit >= 0x30 && unit <= 0x39
}

private func isIdentifierStart(_ unit: UInt16?) -> Bool {
    guard let unit else { return false }
    return (unit >= 0x41 && unit <= 0x5A) || (unit >= 0x61 && unit <= 0x7A) || unit == 0x5F
}

private func isIdentifierPart(_ unit: UInt16?) -> Bool {
    isIdentifierStart(unit) || isDigit(unit)
}

/// How many code units the operator at the start of `unit, next` takes, 0 when there is none.
/// The two-character ones come first, so `<=` wins over `<`.
private func operatorLength(_ unit: UInt16, _ next: UInt16?) -> Int {
    switch (unit, next) {
    case (0x3D, 0x3D), (0x21, 0x3D), (0x3C, 0x3E), (0x3C, 0x3D), (0x3E, 0x3D): return 2
    case (0x2B, _), (0x2D, _), (0x2A, _), (0x2F, _), (0x25, _), (0x5E, _), (0x3D, _), (0x3C, _),
        (0x3E, _):
        return 1
    default: return 0
    }
}

private let punctuation: Set<UInt16> = Set("(){},:.".utf16)

/// The text as the lexer sees it
func text(of units: some Collection<UInt16>) -> String {
    String(decoding: units, as: UTF16.self)
}

public func tokenize(_ source: JSString) throws -> [Token] {
    try tokenize(units: source.units)
}

public func tokenize(_ source: String) throws -> [Token] {
    try tokenize(units: Array(source.utf16))
}

func tokenize(units source: [UInt16]) throws -> [Token] {
    var tokens: [Token] = []
    var pos = 0
    let count = source.count

    func at(_ index: Int) -> UInt16? { index < count ? source[index] : nil }
    func push(_ type: TokenType, from: Int, value: JSString) {
        tokens.append(
            Token(
                type: type, from: from, to: pos, text: JSString(units: Array(source[from..<pos])),
                value: value))
    }
    func indexOf(_ unit: UInt16, from: Int) -> Int? {
        var index = from
        while index < count {
            if source[index] == unit { return index }
            index += 1
        }
        return nil
    }

    let slash: UInt16 = 0x2F
    let star: UInt16 = 0x2A

    while pos < count {
        let char = source[pos]
        let start = pos

        // Whitespace, newlines included, is never significant
        if isCalcWhitespace(char) {
            pos += 1
            continue
        }

        // Line comment
        if char == slash, at(pos + 1) == slash {
            while pos < count, source[pos] != 0x0A { pos += 1 }
            continue
        }

        // Block comment
        if char == slash, at(pos + 1) == star {
            var close: Int?
            var index = pos + 2
            while index + 1 < count {
                if source[index] == star, source[index + 1] == slash {
                    close = index
                    break
                }
                index += 1
            }
            guard let close else {
                throw CalcSyntaxError(
                    "Unterminated comment. Add a closing */.", from: start, to: count)
            }
            pos = close + 2
            continue
        }

        // Number: 42, 3.14, .5, 1e3, 2.5E-2
        if isDigit(char) || (char == 0x2E && isDigit(at(pos + 1))) {
            while isDigit(at(pos)) { pos += 1 }
            if at(pos) == 0x2E {
                pos += 1
                while isDigit(at(pos)) { pos += 1 }
            }
            if at(pos) == 0x65 || at(pos) == 0x45 {
                let signed = at(pos + 1) == 0x2B || at(pos + 1) == 0x2D
                let digitAt = pos + (signed ? 2 : 1)
                if isDigit(at(digitAt)) {
                    pos = digitAt
                    while isDigit(at(pos)) { pos += 1 }
                }
            }
            push(.number, from: start, value: JSString(units: Array(source[start..<pos])))
            continue
        }

        // String in single or double quotes. A doubled quote is one quote: 'it''s'
        if char == 0x27 || char == 0x22 {
            var value: [UInt16] = []
            pos += 1
            while true {
                if pos >= count {
                    throw CalcSyntaxError(
                        "Unterminated string. Add a closing \(text(of: [char])).", from: start,
                        to: count)
                }
                if source[pos] == char {
                    if at(pos + 1) == char {
                        value.append(char)
                        pos += 2
                        continue
                    }
                    pos += 1
                    break
                }
                value.append(source[pos])
                pos += 1
            }
            push(.string, from: start, value: JSString(units: value))
            continue
        }

        // Field name in brackets. ]] is an escaped ]
        if char == 0x5B {
            var value: [UInt16] = []
            pos += 1
            while true {
                if pos >= count {
                    throw CalcSyntaxError(
                        "Unterminated field name. Add a closing ].", from: start, to: count)
                }
                if source[pos] == 0x5D {
                    if at(pos + 1) == 0x5D {
                        value.append(0x5D)
                        pos += 2
                        continue
                    }
                    pos += 1
                    break
                }
                value.append(source[pos])
                pos += 1
            }
            push(.field, from: start, value: JSString(units: value))
            continue
        }

        // Date literal: #2024-01-31#
        if char == 0x23 {
            guard let close = indexOf(0x23, from: pos + 1) else {
                throw CalcSyntaxError(
                    "Unterminated date. Add a closing #.", from: start, to: count)
            }
            pos = close + 1
            let inner = JSString(units: Array(source[(start + 1)..<close]))
            push(.date, from: start, value: trimmed(inner))
            continue
        }

        // Keyword or identifier (function name, or a field name without brackets)
        if isIdentifierStart(char) {
            while isIdentifierPart(at(pos)) { pos += 1 }
            let word = Array(source[start..<pos])
            // The longest keyword is ELSEIF and INCLUDE/EXCLUDE: 7 letters
            let upper = word.count <= 7 ? text(of: word).uppercased() : ""
            if calcKeywords.contains(upper) {
                push(.keyword, from: start, value: JSString(upper))
            } else {
                push(.identifier, from: start, value: JSString(units: word))
            }
            continue
        }

        let operatorSize = operatorLength(char, at(pos + 1))
        if operatorSize > 0 {
            pos += operatorSize
            push(.operator, from: start, value: JSString(units: Array(source[start..<pos])))
            continue
        }

        if punctuation.contains(char) {
            pos += 1
            push(.punctuation, from: start, value: JSString(units: [char]))
            continue
        }

        throw CalcSyntaxError(
            "Unexpected character '\(text(of: [char]))'.", from: start, to: start + 1)
    }

    tokens.append(Token(type: .end, from: count, to: count, text: .empty, value: .empty))
    return tokens
}

/// `String.prototype.trim`
func trimmed(_ string: JSString) -> JSString {
    var units = string.units[...]
    while let first = units.first, isCalcWhitespace(first) { units = units.dropFirst() }
    while let last = units.last, isCalcWhitespace(last) { units = units.dropLast() }
    return JSString(units: Array(units))
}

/// `string.toLowerCase()`, for the case-insensitive name matching. Well-formed stretches go
/// through Unicode's lower-case mapping; a lone surrogate (which a `String` can't hold) stays as
/// it is. The one place it can differ from V8 is a Greek capital sigma at the end of a word,
/// which JavaScript lowers to a final sigma and the per-scalar mapping here to a medial one.
func lowercased(_ string: JSString) -> JSString {
    let units = string.units
    if units.allSatisfy({ $0 < 0x80 }) {
        return JSString(
            units: units.map { $0 >= 0x41 && $0 <= 0x5A ? $0 + 0x20 : $0 })
    }
    var result: [UInt16] = []
    var run: [UInt16] = []
    func flush() {
        if !run.isEmpty { result.append(contentsOf: text(of: run).lowercased().utf16) }
        run.removeAll(keepingCapacity: true)
    }
    var index = 0
    while index < units.count {
        let unit = units[index]
        if UTF16.isLeadSurrogate(unit), index + 1 < units.count,
            UTF16.isTrailSurrogate(units[index + 1])
        {
            run.append(unit)
            run.append(units[index + 1])
            index += 2
        } else if UTF16.isLeadSurrogate(unit) || UTF16.isTrailSurrogate(unit) {
            flush()
            result.append(unit)
            index += 1
        } else {
            run.append(unit)
            index += 1
        }
    }
    flush()
    return JSString(units: result)
}
