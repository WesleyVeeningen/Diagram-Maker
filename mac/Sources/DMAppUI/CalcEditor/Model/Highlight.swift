import DMCalc
import DMCore
import Foundation

// Syntax colours for the formula editor (port of src/ui/calc-editor/highlight.ts). Uses DMCalc's
// lexer, so the colours always agree with what the parser sees. A formula is mostly half typed
// while it is edited, so a lexing error doesn't stop the colouring: everything before it is
// coloured, the rest stays plain. Offsets are UTF-16, the units NSTextView's ranges use.

nonisolated public struct HighlightSegment: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case plain, comment, number, string, date, field, parameter, function, keyword
        case `operator`, punctuation
    }

    public var from: Int
    public var to: Int
    public var kind: Kind
    /// Part of an error's span: underlined
    public var error: Bool

    public var range: NSRange { NSRange(location: from, length: to - from) }
}

/// Tokens up to the first lexing error
nonisolated private func tolerantTokens(_ units: [UInt16]) -> [Token] {
    do {
        return try tokenize(JSString(units: units))
    } catch let error as CalcSyntaxError {
        return (try? tokenize(JSString(units: Array(units.prefix(error.from))))) ?? []
    } catch {
        return []
    }
}

nonisolated private func tokenKind(_ tokens: [Token], _ index: Int) -> HighlightSegment.Kind {
    guard tokens.indices.contains(index) else { return .plain }
    let token = tokens[index]
    func text(_ offset: Int) -> JSString? {
        tokens.indices.contains(index + offset) ? tokens[index + offset].text : nil
    }
    switch token.type {
    case .number: return .number
    case .string: return .string
    case .date: return .date
    case .keyword: return .keyword
    case .operator: return .operator
    case .punctuation: return .punctuation
    case .field:
        // [Parameters].[Name]: both halves are a parameter reference
        if token.value == "Parameters" && text(1) == "." { return .parameter }
        if text(-1) == ".", index >= 2, tokens[index - 2].value == "Parameters" {
            return .parameter
        }
        return .field
    case .identifier:
        // A name followed by ( is a call; a bare name is a field reference
        return text(1) == "(" ? .function : .field
    case .end:
        return .plain
    }
}

nonisolated private func startsComment(_ units: ArraySlice<UInt16>) -> Bool {
    var slice = units.drop { isWhitespaceUnit($0) }
    guard slice.first == 0x2F else { return false }
    slice = slice.dropFirst()
    return slice.first == 0x2F || slice.first == 0x2A
}

nonisolated private func containsComment(_ units: ArraySlice<UInt16>) -> Bool {
    zip(units, units.dropFirst()).contains { $0 == 0x2F && ($1 == 0x2F || $1 == 0x2A) }
}

nonisolated private func isWhitespaceUnit(_ unit: UInt16) -> Bool {
    guard let scalar = Unicode.Scalar(unit) else { return false }
    return scalar.properties.isWhitespace || unit == 0xFEFF
}

/// The formula cut into coloured pieces that cover every character, split again wherever an
/// error span starts or ends
nonisolated public func highlight(_ source: String, _ diagnostics: [CalcDiagnostic] = [])
    -> [HighlightSegment]
{
    let units = Array(source.utf16)
    var pieces: [(from: Int, to: Int, kind: HighlightSegment.Kind)] = []
    var at = 0
    let tokens = tolerantTokens(units).filter { $0.type != .end }
    for (index, token) in tokens.enumerated() {
        if token.from > at {
            let gap = units[at..<token.from]
            pieces.append((at, token.from, containsComment(gap) ? .comment : .plain))
        }
        // A parameter reference includes the dot between its halves
        var kind = tokenKind(tokens, index)
        if token.text == "." && tokenKind(tokens, index - 1) == .parameter { kind = .parameter }
        pieces.append((token.from, token.to, kind))
        at = token.to
    }
    if at < units.count {
        pieces.append((at, units.count, startsComment(units[at...]) ? .comment : .plain))
    }

    let errors = diagnostics.filter { $0.severity == .error && $0.to > $0.from }
    let cuts = Set(errors.flatMap { [$0.from, $0.to] }).sorted()

    var segments: [HighlightSegment] = []
    for piece in pieces {
        let bounds = [piece.from] + cuts.filter { $0 > piece.from && $0 < piece.to } + [piece.to]
        for (from, to) in zip(bounds, bounds.dropFirst()) {
            let error = errors.contains { $0.from < to && $0.to > from }
            segments.append(HighlightSegment(from: from, to: to, kind: piece.kind, error: error))
        }
    }
    return segments
}
