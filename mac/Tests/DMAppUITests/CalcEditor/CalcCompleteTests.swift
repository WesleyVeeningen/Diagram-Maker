import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Port of src/ui/calc-editor/complete.test.ts. `|` marks the caret.
@Suite struct CalcCompleteTests {
    let env = CompletionEnv(fields: ordersDataSource.fields, parameters: [CalcFixtures.topN])

    func at(_ marked: String, _ environment: CompletionEnv? = nil) -> (
        source: String, caret: Int, list: CompletionList?
    ) {
        let caret = marked.utf16.distance(
            from: marked.utf16.startIndex,
            to: marked.firstIndex(of: "|")!.samePosition(in: marked.utf16)!)
        let source = marked.replacingOccurrences(of: "|", with: "")
        return (source, caret, completions(in: source, at: caret, environment ?? env))
    }

    func labels(_ marked: String) -> [String] {
        at(marked).list?.items.map(\.label) ?? []
    }

    @Test func `functions from the catalog for a word, with docs and an example`() throws {
        let list = try #require(at("SU|").list)
        #expect(list.from == 0 && list.to == 2)
        let first = try #require(list.items.first)
        #expect(first.kind == .function && first.label == "SUM" && first.insert == "SUM(")
        #expect(first.description?.isEmpty == false)
        #expect(first.example?.isEmpty == false)
        #expect(!first.signatures.isEmpty)
    }

    @Test func `fields by name after functions`() {
        let items = at("Sal|").list?.items ?? []
        #expect(
            items.contains { $0.kind == .field && $0.label == "Sales" && $0.insert == "[Sales]" })
        #expect(
            items.firstIndex { $0.kind == .field }! > items.lastIndex { $0.kind == .function } ?? -1
        )
    }

    @Test func `keywords, but not TRUE, FALSE or NULL`() {
        #expect(labels("IF [Sales] > 0 TH|").contains("THEN"))
        #expect(!labels("NU|").contains("NULL"))
    }

    @Test func `fields inside an open bracket, matching anywhere in the name`() {
        let list = at("SUM([pro|").list
        #expect(list?.from == 4)
        let names = list?.items.map(\.label) ?? []
        #expect(names.contains("Product") && names.contains("Profit"))
        #expect(labels("[rofit|") == ["Profit"])
    }

    @Test func `parameters after [Parameters].[`() {
        let items = at("[Parameters].[|").list?.items ?? []
        #expect(items.map(\.label) == ["Top N"])
        #expect(items.first?.kind == .parameter && items.first?.insert == "[Top N]")
    }

    @Test func `[Parameters] itself inside a bracket when there are parameters`() {
        #expect(labels("[Par|").contains("Parameters"))
        #expect(
            at("[Par|", CompletionEnv(fields: ordersDataSource.fields, parameters: [])).list == nil)
    }

    @Test func `never the calc being edited`() {
        #expect(labels("[Sal|").contains("Sales"))
        let own = at(
            "[Sal|",
            CompletionEnv(
                fields: ordersDataSource.fields, parameters: [CalcFixtures.topN],
                fieldId: "sales"))
        let offered = own.list?.items.map(\.label) ?? []
        #expect(!offered.contains("Sales"))
    }

    @Test(arguments: ["\"SU|", "// SU|", "/* SU|", "1e|", "x.su|", "#2024|"])
    func `nothing in strings, comments, numbers or after a dot`(marked: String) {
        #expect(at(marked).list == nil)
    }

    @Test func `again after a closed string or comment`() {
        #expect(labels("\"a\" + SU|").contains("SUM"))
        #expect(labels("/* a */ SU|").contains("SUM"))
        #expect(labels("// a\nSU|").contains("SUM"))
    }

    @Test func `offsets are UTF-16, like NSTextView's ranges`() {
        let list = at("\"😀\" + SU|").list
        #expect(list?.from == 7 && list?.to == 9)
    }

    // MARK: Accepting

    @Test func `replaces the typed word and puts the caret after the (`() throws {
        let (source, _, list) = at("SU|")
        let result = applyCompletion(source, try #require(list), try #require(list?.items.first))
        #expect(result == ("SUM(", 4))
    }

    @Test func `steps over a ( that is already there`() throws {
        let (source, _, list) = at("SU|([Sales])")
        let result = applyCompletion(source, try #require(list), try #require(list?.items.first))
        #expect(result == ("SUM([Sales])", 4))
    }

    @Test func `replaces a closing ] right after the caret`() throws {
        let (source, _, list) = at("SUM([Pro|])")
        let profit = try #require(list?.items.first { $0.label == "Profit" })
        let result = applyCompletion(source, try #require(list), profit)
        #expect(result == ("SUM([Profit])", 12))
    }

    @Test func `escapes ] in field names`() throws {
        var field = ordersDataSource.fields[0]
        field.base.name = "a]b"
        let (source, _, list) = at("[a|", CompletionEnv(fields: [field], parameters: []))
        let item = try #require(list?.items.first)
        #expect(applyCompletion(source, try #require(list), item).text == "[a]]b]")
    }
}
