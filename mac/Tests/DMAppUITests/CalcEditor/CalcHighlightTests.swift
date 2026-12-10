import DMCalc
import Foundation
import Testing

@testable import DMAppUI

/// Port of src/ui/calc-editor/highlight.test.ts
@Suite struct CalcHighlightTests {
    /// [text, kind] pairs, with "error" added on underlined ones, so a failure reads like the
    /// formula
    func pieces(_ source: String, _ segments: [HighlightSegment]) -> [[String]] {
        segments.map { segment in
            let text = (source as NSString).substring(with: segment.range)
            return [text, segment.kind.rawValue] + (segment.error ? ["error"] : [])
        }
    }

    @Test func `colours every token and covers every character`() {
        let source = "IF SUM([Sales]) > 1.5 THEN \"big\" ELSE #2024-01-01# END"
        let segments = highlight(source)
        #expect(segments.map { (source as NSString).substring(with: $0.range) }.joined() == source)
        #expect(
            pieces(source, segments).filter { $0[1] != "plain" } == [
                ["IF", "keyword"], ["SUM", "function"], ["(", "punctuation"], ["[Sales]", "field"],
                [")", "punctuation"], [">", "operator"], ["1.5", "number"], ["THEN", "keyword"],
                ["\"big\"", "string"], ["ELSE", "keyword"], ["#2024-01-01#", "date"],
                ["END", "keyword"],
            ])
    }

    @Test func `both halves of a parameter reference and the dot between them`() {
        let source = "[Parameters].[Top N]"
        #expect(
            pieces(source, highlight(source)) == [
                ["[Parameters]", "parameter"], [".", "parameter"], ["[Top N]", "parameter"],
            ])
    }

    @Test func `comments`() {
        let source = "SUM([Sales]) // total\n/* note */ + 1"
        #expect(pieces(source, highlight(source)).contains([" // total\n/* note */ ", "comment"]))
    }

    @Test func `colours up to a lexing error and leaves the rest plain`() {
        let source = "SUM([Sales]) + \"unclosed"
        let segments = pieces(source, highlight(source))
        #expect(
            Array(segments.prefix(4)) == [
                ["SUM", "function"], ["(", "punctuation"], ["[Sales]", "field"],
                [")", "punctuation"],
            ])
        #expect(segments.last == [" \"unclosed", "plain"])
    }

    @Test func `splits segments where an error starts and ends`() {
        let source = "SUM([Profit]) / [Sales]"
        let error = CalcDiagnostic(severity: .error, message: "x", from: 17, to: 22)
        let segments = pieces(source, highlight(source, [error]))
        #expect(segments.contains(["[", "field"]))
        #expect(segments.contains(["Sales", "field", "error"]))
        #expect(segments.contains(["]", "field"]))
    }

    @Test func `ignores warnings and zero-width errors`() {
        let segments = highlight(
            "SUM([Sales])",
            [
                CalcDiagnostic(severity: .warning, message: "w", from: 0, to: 3),
                CalcDiagnostic(severity: .error, message: "e", from: 5, to: 5),
            ])
        #expect(!segments.contains { $0.error })
    }

    @Test func `ranges are UTF-16, so text after an emoji lines up`() {
        let source = "\"😀\" + [Sales]"
        let field = highlight(source).first { $0.kind == .field }
        #expect(field?.range == NSRange(location: 7, length: 7))
    }

    /// The editor underlines the character before an error with no width
    @Test func `a zero-width error still underlines one character`() {
        let atEnd = CalcDiagnostic(severity: .error, message: "e", from: 4, to: 4)
        #expect(FormulaStyle.underlineRange(atEnd, length: 4) == NSRange(location: 3, length: 1))
        let atStart = CalcDiagnostic(severity: .error, message: "e", from: 0, to: 0)
        #expect(FormulaStyle.underlineRange(atStart, length: 4) == NSRange(location: 0, length: 1))
        #expect(FormulaStyle.underlineRange(atStart, length: 0) == nil)
    }
}
