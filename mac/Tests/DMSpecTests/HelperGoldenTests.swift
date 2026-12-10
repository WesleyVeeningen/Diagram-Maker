import DMCore
import Foundation
import Testing

@testable import DMSpec

private let scripts = Fixtures.files(in: "fixtures/spec/helpers", suffix: ".json")

/// The helpers slice 1 needs, under the names the web scripts call them by
private let portedCalls: Set<String> = [
    "addDataSource", "addSheet", "addFieldToShelf", "removeField", "moveField", "setAggregation",
    "renameSheet", "addParameter", "setParameterValue",
]

/// Arguments in a helper script are JSON, so each helper gets its arguments decoded here: the
/// shapes below are the web's TypeScript interfaces (`ShelfTarget`, `NewPill`, `NewSheet`).
private enum Replay {
    static func id(_ value: JSONValue) throws -> Id {
        try readString(value)
    }

    static func readString(_ value: JSONValue) throws -> JSString {
        guard case .string(let text) = value else {
            throw SpecDecodingError(path: .root, message: "not a string")
        }
        return text
    }

    static func shelfTarget(_ value: JSONValue) throws -> ShelfTarget {
        var object = try ObjectDecoder(value, path: .root)
        let shelf = try object.string("shelf").string
        let index = try object.intIfPresent("index")
        if shelf == "marks" {
            let encoding = try object.string("encoding").string
            let layerId = try object.idIfPresent("layerId")
            try object.finish()
            return .marks(
                encoding: try #require(EncodingName(encoding)), layerId: layerId, index: index)
        }
        try object.finish()
        return .shelf(try #require(ShelfName(rawValue: shelf)), index: index)
    }

    static func newPill(_ value: JSONValue?) throws -> NewPill {
        guard let value else { return NewPill() }
        var object = try ObjectDecoder(value, path: .root)
        let pill = NewPill(
            id: try object.idIfPresent("id"), role: try object.decodeIfPresent("role"),
            kind: try object.decodeIfPresent("kind"),
            aggregation: try object.decodeIfPresent("aggregation"),
            date: try object.decodeIfPresent("date"))
        try object.finish()
        return pill
    }

    static func newSheet(_ value: JSONValue) throws -> NewSheet {
        var object = try ObjectDecoder(value, path: .root)
        let sheet = NewSheet(
            dataSourceId: try object.id("dataSourceId"), id: try object.idIfPresent("id"),
            name: try object.stringIfPresent("name"))
        try object.finish()
        return sheet
    }

    static func newParameter(_ value: JSONValue) throws -> NewParameter {
        var object = try ObjectDecoder(value, path: .root)
        let parameter = NewParameter(
            id: try object.idIfPresent("id"), name: try object.string("name"),
            dataType: try object.decode("dataType"), value: try object.decode("value"),
            allowed: try object.decode("allowed"), onOpen: try object.decodeIfPresent("onOpen"),
            format: try object.stringIfPresent("format"))
        try object.finish()
        return parameter
    }

    /// `nil` when the helper isn't ported yet
    static func run(_ call: String, _ args: [JSONValue], on workbook: Workbook) throws -> Workbook?
    {
        switch call {
        case "addDataSource":
            return try addDataSource(workbook, DataSource(json: args[0]))
        case "addSheet":
            return try addSheet(workbook, newSheet(args[0]))
        case "addFieldToShelf":
            return try addFieldToShelf(
                workbook, id(args[0]), id(args[1]), shelfTarget(args[2]),
                newPill(args.count > 3 ? args[3] : nil))
        case "removeField":
            return try removeField(workbook, id(args[0]), id(args[1]))
        case "moveField":
            return try moveField(workbook, id(args[0]), id(args[1]), shelfTarget(args[2]))
        case "setAggregation":
            return try setAggregation(
                workbook, id(args[0]), id(args[1]), try Aggregation(json: args[2]))
        case "renameSheet":
            return try renameSheet(workbook, id(args[0]), readString(args[1]))
        case "addParameter":
            return try addParameter(workbook, newParameter(args[0]))
        case "setParameterValue":
            return try setParameterValue(workbook, id(args[0]), try Scalar(json: args[1]))
        default:
            return nil
        }
    }
}

/// Replays a script, checking every step whose helper is ported. Returns the calls it checked.
private func replay(script name: String) throws -> [String] {
    let golden = try Fixtures.json("fixtures/spec/helpers/\(name)")
    guard case .object(let script) = golden, let start = script["start"],
        case .array(let steps)? = script["steps"]
    else {
        Issue.record("\(name) has no start and steps")
        return []
    }
    var previous = try Workbook(json: start)
    #expect(previous == createWorkbook(), "\(name) starts from createWorkbook()")

    var checked: [String] = []
    for (number, raw) in steps.enumerated() {
        guard case .object(let step) = raw, case .string(let callName)? = step["call"],
            case .array(let args)? = step["args"], let expected = step["workbook"]
        else {
            Issue.record("step \(number) of \(name) is malformed")
            continue
        }
        let call = callName.string
        let comment = Comment(rawValue: "\(name) step \(number): \(call)")

        if case .string(let message)? = step["error"] {
            do {
                guard try Replay.run(call, args, on: previous) != nil else { continue }
                Issue.record("\(name) step \(number): \(call) did not throw")
            } catch let error as SpecError {
                #expect(error.message == message.string, comment)
            }
            // A helper that throws leaves the workbook as it was
            #expect(previous.json == expected, comment)
        } else if let result = try Replay.run(call, args, on: previous) {
            #expect(result.json == expected, comment)
            previous = result
        } else {
            // Not ported yet: carry on from the golden's own result
            previous = try Workbook(json: expected)
            continue
        }
        checked.append(call)
    }
    return checked
}

@Suite struct HelperGoldenTests {
    /// Each step starts from the workbook the golden holds after the step before (or, once a
    /// step is checked, from our own result, which has to be equal), so a helper that isn't
    /// ported yet leaves the steps after it checkable.
    @Test(arguments: scripts)
    func `a helper script gives the same workbook after every step`(name: String) throws {
        _ = try replay(script: name)
    }

    @Test func `every helper of the first slice is replayed against a golden`() throws {
        let checked = Set(try scripts.flatMap { try replay(script: $0) })
        let slice: Set<String> = [
            "addDataSource", "addSheet", "addFieldToShelf", "removeField", "moveField",
            "setAggregation",
        ]
        #expect(slice.isSubset(of: checked), "not replayed: \(slice.subtracting(checked))")
        #expect(checked.isSubset(of: portedCalls))
    }

    @Test func `the error steps record the web's messages`() throws {
        let messages: Set<String> = try Set(
            ["errors.json"].flatMap { (name: String) throws -> [String] in
                guard case .object(let script) = try Fixtures.json("fixtures/spec/helpers/\(name)"),
                    case .array(let steps)? = script["steps"]
                else { return [] }
                return steps.compactMap {
                    guard case .object(let step) = $0, case .string(let error)? = step["error"]
                    else {
                        return nil
                    }
                    return error.string
                }
            })
        #expect(messages.contains("Id \"sheet1\" is already used"))
        #expect(messages.contains("Unknown data source \"nope\""))
        #expect(messages.contains("Unknown field \"nope\" in data source \"orders\""))
        #expect(messages.contains("Unknown sheet \"sheet9\""))
        #expect(messages.contains("Unknown pill \"p9\" on sheet \"sheet1\""))
    }
}
