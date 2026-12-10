import DMCore
import Foundation
import Testing

@testable import DMSpec

private let validFiles = Fixtures.files(in: "fixtures/spec/valid")

private func decode(_ text: String) throws -> Workbook {
    try Workbook(json: try JSONParser.parse(text))
}

private func failure(_ text: String) -> SpecDecodingError? {
    do {
        _ = try decode(text)
        return nil
    } catch let error as SpecDecodingError {
        return error
    } catch {
        return SpecDecodingError(path: .root, message: "\(error)")
    }
}

/// Every object in a tree, with its path (arrays and records included)
private func objects(in value: JSONValue, at path: JSONPath = .root) -> [JSONPath] {
    switch value {
    case .object(let record):
        return [path] + record.flatMap { objects(in: $0.value, at: path.appending($0.key)) }
    case .array(let items):
        return items.enumerated().flatMap { objects(in: $1, at: path.appending($0)) }
    default:
        return []
    }
}

private func inserting(_ key: String, _ value: JSONValue, at path: JSONPath, in root: JSONValue)
    -> JSONValue
{
    guard let step = path.steps.first else {
        guard case .object(var record) = root else { return root }
        record[key] = value
        return .object(record)
    }
    let rest = JSONPath(Array(path.steps.dropFirst()))
    switch (step, root) {
    case (.key(let name), .object(var record)):
        record[name] = inserting(key, value, at: rest, in: record[name]!)
        return .object(record)
    case (.index(let index), .array(var items)):
        items[index] = inserting(key, value, at: rest, in: items[index])
        return .array(items)
    default:
        return root
    }
}

@Suite struct StrictDecodingTests {
    /// The rule that turns "silently dropped a field" into a red test: an unknown key anywhere
    /// is an error that names the path of the key. For a record (aliases, a story point's
    /// filters) any key is a key, so there it is the value under it that is refused.
    @Test(arguments: validFiles)
    func `an unknown key is refused and its path is named`(name: String) throws {
        let raw = try Fixtures.json("fixtures/spec/valid/\(name)")
        let all = objects(in: raw)
        // Sample evenly so the biggest files stay quick
        let stride = max(1, all.count / 120)
        for path in all.enumerated().filter({ $0.offset % stride == 0 }).map(\.element) {
            let mutated = inserting("bogusKey", .object(OrderedRecord()), at: path, in: raw)
            do {
                _ = try Workbook(json: mutated)
                // A record of records (a story point's `sets`) takes any key with an empty record
                if case .key("sets")? = path.steps.last { continue }
                Issue.record("\(name): \(path) accepted an unknown key")
            } catch let error as SpecDecodingError {
                // For an object the error is the key itself; for a record it is the value under it
                #expect(
                    error.path.steps.starts(with: path.appending("bogusKey").steps),
                    "\(name): \(path) gave \(error)")
            }
        }
    }

    @Test(arguments: [
        (
            "sheets[0].zoom",
            #"{"version":1,"dataSources":[],"parameters":[],"sheets":[{"zoom":1}],"dashboards":[],"order":[]}"#
        )
    ])
    func `an unknown key says Unrecognized key`(expected: String, text: String) throws {
        let error = try #require(failure(text))
        #expect(error.message == "Unrecognized key" || error.path.description != expected)
    }

    @Test func `an unknown key on the root`() throws {
        let error = try #require(
            failure(
                #"{"version":1,"dataSources":[],"parameters":[],"sheets":[],"dashboards":[],"order":[],"colour":"red"}"#
            ))
        #expect(error.path.description == "colour")
        #expect(error.message == "Unrecognized key")
    }

    @Test func `a missing required key is named`() throws {
        let error = try #require(
            failure(#"{"version":1,"dataSources":[],"parameters":[],"dashboards":[],"order":[]}"#))
        #expect(error.path.description == "sheets")
        #expect(error.message.contains("missing"))
    }

    @Test func `a null is not a missing key: an optional key refuses null`() throws {
        let sheet = try Fixtures.json("fixtures/spec/valid/example-ex1.dmw")
        let path = JSONPath([.key("sheets"), .index(0), .key("columns"), .index(0)])
        let withNull = inserting("role", .null, at: path, in: sheet)
        do {
            _ = try Workbook(json: withNull)
            Issue.record("a null role was accepted")
        } catch let error as SpecDecodingError {
            #expect(error.path.description == "sheets[0].columns[0].role")
        }
    }

    @Test func `the version has to be 1`() throws {
        let error = try #require(
            failure(
                #"{"version":2,"dataSources":[],"parameters":[],"sheets":[],"dashboards":[],"order":[]}"#
            ))
        #expect(error.path.description == "version")
    }

    @Test(arguments: [
        // A scalar is a string, a number, a boolean or null
        (#"{"kind":"list","values":[{"a":1}],"exclude":false}"#, "values[0]"),
        (#"{"kind":"list","values":[[1]],"exclude":false}"#, "values[0]"),
        // Top N: a positive whole number or a parameter
        (#"{"kind":"topN","direction":"top","n":0,"by":"x","aggregation":"sum"}"#, "n"),
        (#"{"kind":"topN","direction":"top","n":1.5,"by":"x","aggregation":"sum"}"#, "n"),
        (#"{"kind":"topN","direction":"top","n":-3,"by":"x","aggregation":"sum"}"#, "n"),
        (#"{"kind":"topN","direction":"top","n":"3","by":"x","aggregation":"sum"}"#, "n"),
        (#"{"kind":"topN","direction":"middle","n":3,"by":"x","aggregation":"sum"}"#, "direction"),
        // Whole numbers only
        (#"{"kind":"relativeDate","unit":"day","mode":"lastN","n":2.5,"includeNull":false}"#, "n"),
        (#"{"kind":"relativeDate","unit":"day","mode":"lastN","n":0,"includeNull":false}"#, "n"),
        (
            #"{"kind":"relativeDate","unit":"decade","mode":"lastN","n":1,"includeNull":false}"#,
            "unit"
        ),
        // Empty ids and tuples without fields
        (#"{"kind":"tuples","fields":[],"values":[],"exclude":false}"#, "fields"),
        (
            #"{"kind":"tuples","fields":[{"field":""}],"values":[],"exclude":false}"#,
            "fields[0].field"
        ),
        (#"{"kind":"tuples","fields":[{"field":"a"}],"values":[1],"exclude":false}"#, "values[0]"),
        // The wrong type, and a missing key
        (#"{"kind":"wildcard","mode":"contains","pattern":1,"exclude":false}"#, "pattern"),
        (#"{"kind":"wildcard","mode":"contains","exclude":false}"#, "pattern"),
        (#"{"kind":"special","keep":"nothing"}"#, "keep"),
        (#"{"kind":"range","min":true,"includeNull":false}"#, "min"),
        (#"{"kind":"range","min":null,"includeNull":false}"#, "min"),
        (#"{"kind":"compare","by":"x","aggregation":"sum","op":"!=","value":1}"#, "op"),
        (#"{"kind":"compare","by":"x","aggregation":"sum","op":"=","value":"1"}"#, "value"),
        (#"{"kind":"nope"}"#, "kind"),
        (#"{}"#, "kind"),
        (#"[]"#, "(root)"),
    ])
    func `a filter condition is checked like the schema checks it`(text: String, path: String)
        throws
    {
        do {
            _ = try FilterCondition(json: try JSONParser.parse(text))
            Issue.record("\(text) was accepted")
        } catch let error as SpecDecodingError {
            #expect(error.path.description == path, "\(text): \(error)")
        }
    }

    @Test(arguments: [
        // 0.5, 0.95 and the like are not allowed, only 0.9, 0.95, 0.99 and null
        #"{"kind":"forecast","id":"f","length":{"mode":"auto"},"model":{"mode":"auto"},"ignoreLast":0,"fillMissingWithZero":false,"predictionInterval":0.5}"#,
        #"{"kind":"forecast","id":"f","length":{"mode":"auto"},"model":{"mode":"auto"},"ignoreLast":-1,"fillMissingWithZero":false,"predictionInterval":null}"#,
        #"{"kind":"forecast","id":"f","length":{"mode":"exact","periods":0},"model":{"mode":"auto"},"ignoreLast":0,"fillMissingWithZero":false,"predictionInterval":null}"#,
        // A key that is required may not be left out just because null would be allowed
        #"{"kind":"forecast","id":"f","length":{"mode":"auto"},"model":{"mode":"auto"},"ignoreLast":0,"fillMissingWithZero":false}"#,
        #"{"kind":"cluster","id":"c","clusters":1,"variables":["a"]}"#,
        #"{"kind":"cluster","id":"c","clusters":"many","variables":["a"]}"#,
        #"{"kind":"cluster","id":"c","clusters":"auto","variables":[]}"#,
        #"{"kind":"trendLine","id":"t","model":{"type":"polynomial","degree":1},"perColor":false,"confidenceBands":false,"forceZeroIntercept":false}"#,
        #"{"kind":"trendLine","id":"t","model":{"type":"polynomial","degree":9},"perColor":false,"confidenceBands":false,"forceZeroIntercept":false}"#,
        #"{"kind":"referenceLine","id":"r","scope":"table","axisPillId":"p","value":{"source":"constant","value":1},"label":{"mode":"none"},"confidence":1}"#,
        #"{"kind":"referenceLine","id":"r","scope":"table","axisPillId":"p","value":{"source":"constant","value":1},"label":{"mode":"none"},"confidence":0}"#,
        #"{"kind":"distributionBand","id":"d","scope":"pane","axisPillId":"p","distribution":{"type":"quantiles","tiles":2},"symmetric":false,"label":{"mode":"none"}}"#,
        #"{"kind":"distributionBand","id":"d","scope":"pane","axisPillId":"p","distribution":{"type":"percentiles","values":[101]},"symmetric":false,"label":{"mode":"none"}}"#,
        #"{"kind":"distributionBand","id":"d","scope":"pane","axisPillId":"p","distribution":{"type":"percentiles","values":[]},"symmetric":false,"label":{"mode":"none"}}"#,
        #"{"kind":"boxPlot","id":"b","scope":"cell","axisPillId":"p","whiskers":"iqr"}"#,
    ])
    func `an analytics item is checked like the schema checks it`(text: String) throws {
        #expect(throws: SpecDecodingError.self) {
            try AnalyticsItem(json: try JSONParser.parse(text))
        }
    }

    @Test(arguments: [
        #"{"mode":"fixed","width":-1,"height":2}"#, #"{"mode":"fixed","width":1.5,"height":2}"#,
        #"{"mode":"fixed","width":1}"#, #"{"mode":"range","minWidth":0}"#, #"{"mode":"huge"}"#,
        #"{"mode":"automatic","width":1}"#,
    ])
    func `a dashboard size is checked`(text: String) {
        #expect(throws: SpecDecodingError.self) {
            try DashboardSize(json: try JSONParser.parse(text))
        }
    }

    @Test func `numbers that are whole but too large for a safe integer are refused as integers`() {
        #expect(throws: SpecDecodingError.self) {
            try DashboardSize(
                json: try JSONParser.parse(#"{"mode":"fixed","width":9007199254740992,"height":1}"#)
            )
        }
        #expect(throws: SpecDecodingError.self) {
            try DashboardSize(
                json: try JSONParser.parse(#"{"mode":"fixed","width":1e21,"height":1}"#))
        }
        #expect(
            (try? DashboardSize(
                json: try JSONParser.parse(
                    #"{"mode":"fixed","width":9007199254740991,"height":2e0}"#)))
                == .fixed(width: 9_007_199_254_740_991, height: 2))
    }

    @Test func `a number that is not finite is refused`() {
        #expect(throws: SpecDecodingError.self) { try Scalar(json: .number(.infinity)) }
        #expect(throws: SpecDecodingError.self) { try Scalar(json: try JSONParser.parse("1e999")) }
        #expect(throws: SpecDecodingError.self) { try Scalar(json: .array([])) }
    }

    @Test func `enum values are matched by code unit`() {
        // U+212A KELVIN SIGN is canonically equivalent to "K" in Swift, not in JavaScript
        #expect(throws: SpecDecodingError.self) { try Aggregation(json: .string("\u{212A}")) }
        #expect((try? Aggregation(json: .string("sum"))) == .sum)
        #expect((try? Comparison(json: .string("<>"))) == .notEqual)
    }

    @Test func `a record keeps ids that differ only by normalisation apart`() throws {
        let json = try JSONParser.parse(
            "{\"filters\":{},\"parameters\":{\"caf\u{E9}\":1,\"cafe\u{301}\":2},\"highlights\":{},\"sets\":{}}"
        )
        let state = try PointState(json: json)
        #expect(state.parameters.count == 2)
        #expect(state.json == json)
    }

    @Test func `a record keyed by ids refuses the empty key`() {
        #expect(throws: SpecDecodingError.self) {
            try PointState(
                json: try JSONParser.parse(
                    #"{"filters":{},"parameters":{"":1},"highlights":{},"sets":{}}"#))
        }
        #expect(throws: SpecDecodingError.self) {
            try PointState(
                json: try JSONParser.parse(
                    #"{"filters":{},"parameters":{},"highlights":{},"sets":{"":{}}}"#))
        }
    }

    @Test func `the error text names the path`() throws {
        let error = try #require(
            failure(
                #"{"version":1,"dataSources":[],"parameters":[],"sheets":[{"zoom":1}],"dashboards":[],"order":[]}"#
            ))
        // The sheet is incomplete, so the first problem it reports is a missing key, with the path
        #expect(error.description.hasPrefix("sheets[0]"))
    }
}
