import DMCore
import Foundation
import Testing

@testable import DMSpec

/// The examples are the web's, built again in Swift: each one has to give the JSON the web gives
/// (`fixtures/spec/valid/example-<id>.dmw`) and pass `validate()` without a single diagnostic.
@Suite struct ExamplesTests {
    @Test func `there are 13 chart examples and the dashboard`() {
        #expect(chartExamples.count == 13)
        #expect(examples.map(\.id) == (1...13).map { "ex\($0)" } + ["dashboard"])
    }

    @Test(arguments: examples.map(\.id))
    func `an example builds the same JSON as the web's`(id: String) throws {
        let example = try #require(examples.first { $0.id == id })
        let golden = try Fixtures.json("fixtures/spec/valid/example-\(id).dmw")
        #expect(example.workbook.json == golden)
        #expect(try Workbook(json: golden) == example.workbook)
    }

    @Test(arguments: examples.map(\.id))
    func `an example is valid`(id: String) throws {
        let example = try #require(examples.first { $0.id == id })
        #expect(validate(example.workbook).isEmpty)
    }
}
