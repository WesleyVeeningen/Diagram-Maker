import DMCore
import Testing

@testable import DMCalc

/// The function catalog equals the web catalog: names, order, categories, docs, examples and
/// every signature with its parameters, return rule and level.
@Suite struct CatalogTests {
    private static func web() throws -> [JSONValue] {
        let parsed = try JSONParser.parse(WebCatalog.json)
        return try #require(parsed.array)
    }

    @Test func `catalog equals the web catalog`() throws {
        let web = try Self.web()
        #expect(web.count == functionCatalog.count)
        #expect(web.compactMap { $0["name"]?.text } == functionCatalog.map(\.name))

        for (expected, actual) in zip(web, functionCatalog) {
            #expect(expected["category"]?.text == actual.category.rawValue, "\(actual.name)")
            #expect(expected["description"]?.text == actual.description, "\(actual.name)")
            #expect(expected["example"]?.text == actual.example, "\(actual.name)")

            let signatures = expected["signatures"]?.array ?? []
            #expect(signatures.count == actual.signatures.count, "\(actual.name)")
            for (sig, mine) in zip(signatures, actual.signatures) {
                #expect(sig["label"]?.text == mine.label)
                #expect(sig["returns"]?.text == mine.returns.rawValue, "\(mine.label)")
                #expect(sig["level"]?.text == mine.level.rawValue, "\(mine.label)")
                let params = sig["params"]?.array ?? []
                #expect(params.count == mine.params.count, "\(mine.label)")
                for (param, own) in zip(params, mine.params) {
                    #expect(param["name"]?.text == own.name, "\(mine.label)")
                    #expect(param["type"]?.text == own.type.rawValue, "\(mine.label)")
                    #expect(param["optional"] == .bool(own.optional), "\(mine.label)")
                }
            }
        }
    }

    @Test func `every example in the goldens is a catalog example`() throws {
        let golden = try Fixtures.json("golden/calc/function-examples.json")
        let formulas = Set((golden["cases"]?.array ?? []).compactMap { $0["formula"]?.text })
        let examples = Set(functionCatalog.map(\.example).filter { !$0.isEmpty })
        #expect(formulas == examples)
    }

    @Test func `lookup is case-insensitive and completion is by prefix`() {
        #expect(findFunction("sum")?.name == "SUM")
        #expect(findFunction("Nope") == nil)
        #expect(completeFunction("rank").map(\.name).first == "RANK")
        #expect(completeFunction("RANK_").count == 4)
    }
}
