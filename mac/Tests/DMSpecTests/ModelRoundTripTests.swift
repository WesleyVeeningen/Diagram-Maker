import DMCore
import Foundation
import Testing

@testable import DMSpec

private let validFiles = Fixtures.files(in: "fixtures/spec/valid")
private let canonicalFiles = Fixtures.files(in: "fixtures/spec/canonical", suffix: ".dmw")

private func parse(_ text: String) throws -> JSONValue {
    var body = text
    if body.unicodeScalars.first == "\u{FEFF}" {
        body = String(String.UnicodeScalarView(body.unicodeScalars.dropFirst()))
    }
    return try JSONParser.parse(body)
}

/// Decoding and encoding again must give back the very same JSON tree: every key the file has
/// is in the model (nothing is dropped) and the model has no key the file hasn't (nothing is
/// invented), with a missing key still missing and a `null` still `null`.
@Suite struct ModelRoundTripTests {
    @Test(arguments: validFiles)
    func `a valid file decodes and encodes to the same JSON tree`(name: String) throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/valid/\(name)"))
        let workbook = try Workbook(json: raw)
        #expect(workbook.json == raw)
    }

    @Test(arguments: canonicalFiles)
    func `a canonical file decodes and encodes to the same JSON tree`(name: String) throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/canonical/\(name)"))
        #expect(try Workbook(json: raw).json == raw)
    }

    @Test func `the model values are Sendable and Hashable`() throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/valid/everything-sheet.dmw"))
        let workbook = try Workbook(json: raw)
        let copy = workbook
        #expect(copy == workbook)
        #expect(Set([workbook, copy]).count == 1)
        var changed = workbook
        changed.order.append("extra")
        #expect(changed != workbook)
    }

    @Test func `ids that differ only in Unicode normalisation are two ids`() throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/valid/edge-canonical.dmw"))
        let workbook = try Workbook(json: raw)
        let fields = workbook.dataSources[0].fields.filter { $0.name.string.hasPrefix("Café") }
        #expect(fields.count == 2)
        #expect(fields[0].id != fields[1].id)
        #expect(fields[0].id.string == fields[1].id.string)  // Swift can't tell them apart
        #expect(findField(workbook.dataSources[0], fields[0].id)?.name == fields[0].name)
        #expect(findField(workbook.dataSources[0], fields[1].id)?.name == fields[1].name)
    }

    @Test func `a record keeps a lone surrogate key and both spellings of café`() throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/valid/edge-canonical.dmw"))
        let workbook = try Workbook(json: raw)
        let aliases = try #require(workbook.dataSources[0].fields.last?.base.aliases)
        #expect(aliases[JSString(units: [0xD800])] == "lone surrogate")
        #expect(aliases[JSString("caf\u{E9}")] == "composed")
        #expect(aliases[JSString("cafe\u{301}")] == "decomposed")
        #expect(aliases["2"] == "two")
    }

    @Test func `a Scalar null stays null and a missing stories key stays missing`() throws {
        let raw = try parse(try Fixtures.text("fixtures/spec/valid/edge-canonical.dmw"))
        let workbook = try Workbook(json: raw)
        let blank = try #require(workbook.parameters.first { $0.id == "blank" })
        #expect(blank.value == .null)
        guard case .list(let values) = blank.allowed else {
            Issue.record("not a list")
            return
        }
        #expect(values.first?.value == .null)

        // The edge file has stories; one without stories keeps no `stories` key at all
        let plain = try Workbook(
            json: try parse(try Fixtures.text("fixtures/spec/valid/example-ex1.dmw")))
        #expect(plain.stories == nil)
        guard case .object(let record) = plain.json else {
            Issue.record("not an object")
            return
        }
        #expect(record["stories"] == nil)
        var empty = plain
        empty.stories = []
        guard case .object(let withEmpty) = empty.json else {
            Issue.record("not an object")
            return
        }
        #expect(withEmpty["stories"] == .array([]))
    }

    @Test func `a required key that is null survives: no prediction interval`() throws {
        let json = try JSONParser.parse(
            #"{"kind":"forecast","id":"fc","length":{"mode":"auto"},"model":{"mode":"auto"},"ignoreLast":0,"fillMissingWithZero":false,"predictionInterval":null}"#
        )
        let item = try AnalyticsItem(json: json)
        guard case .forecast(let forecast) = item else {
            Issue.record("not a forecast")
            return
        }
        #expect(forecast.predictionInterval == .none)
        #expect(item.json == json)
    }
}
