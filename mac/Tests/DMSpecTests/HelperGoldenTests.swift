import DMCore
import Foundation
import Testing

@testable import DMSpec

private let scripts = Fixtures.files(in: "fixtures/spec/helpers", suffix: ".json")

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

    /// A value that goes in without its id: the id the script gave, if any, and the value with a
    /// placeholder in its place (the helper ignores it and makes one up when none is given)
    static func withoutId(_ value: JSONValue) throws -> (id: Id?, value: JSONValue) {
        guard case .object(var record) = value else {
            throw SpecDecodingError(path: .root, message: "not an object")
        }
        var given: Id?
        if case .string(let text)? = record["id"] { given = text }
        record["id"] = .string("placeholder")
        return (given, .object(record))
    }

    static func changes(_ value: JSONValue) throws -> JSONValue { value }

    static func stringOption<T: StringEnum>(_ value: JSONValue) throws -> T { try T(json: value) }

    static func sort(_ value: JSONValue) throws -> Sort? {
        if case .null = value { return nil }
        return try Sort(json: value)
    }

    static func sheetOptions(_ value: JSONValue) throws -> SheetOptionsChanges {
        var object = try ObjectDecoder(value, path: .root)
        let changes = SheetOptionsChanges(
            showEmptyRows: try object.boolIfPresent("showEmptyRows"),
            showEmptyColumns: try object.boolIfPresent("showEmptyColumns"),
            stack: try object.decodeIfPresent("stack"),
            aggregateMeasures: try object.boolIfPresent("aggregateMeasures"))
        try object.finish()
        return changes
    }

    static func totals(_ value: JSONValue) throws -> TotalsChanges {
        var object = try ObjectDecoder(value, path: .root)
        let changes = TotalsChanges(
            rowGrandTotals: try object.boolIfPresent("rowGrandTotals"),
            columnGrandTotals: try object.boolIfPresent("columnGrandTotals"),
            rowGrandTotalsAt: try object.decodeIfPresent("rowGrandTotalsAt"),
            columnGrandTotalsAt: try object.decodeIfPresent("columnGrandTotalsAt"),
            using: try object.decodeIfPresent("using"))
        try object.finish()
        return changes
    }

    static func newDashboard(_ value: JSONValue) throws -> NewDashboard {
        var object = try ObjectDecoder(value, path: .root)
        let options = NewDashboard(
            id: try object.idIfPresent("id"), name: try object.stringIfPresent("name"),
            size: try object.decodeIfPresent("size"))
        try object.finish()
        return options
    }

    static func newCalculatedField(_ value: JSONValue) throws -> NewCalculatedField {
        var object = try ObjectDecoder(value, path: .root)
        let calc = NewCalculatedField(
            id: try object.idIfPresent("id"), name: try object.string("name"),
            formula: try object.string("formula"), dataType: try object.decode("dataType"),
            role: try object.decode("role"), kind: try object.decodeIfPresent("kind"),
            defaultAggregation: try object.decodeIfPresent("defaultAggregation"))
        try object.finish()
        return calc
    }

    static func calculatedFieldChanges(_ value: JSONValue) throws -> CalculatedFieldChanges {
        var object = try ObjectDecoder(value, path: .root)
        let changes = CalculatedFieldChanges(
            name: try object.stringIfPresent("name"),
            formula: try object.stringIfPresent("formula"),
            dataType: try object.decodeIfPresent("dataType"),
            role: try object.decodeIfPresent("role"),
            kind: try object.decodeIfPresent("kind"),
            defaultAggregation: try object.decodeIfPresent("defaultAggregation"))
        try object.finish()
        return changes
    }

    static func hierarchy(_ value: JSONValue) throws -> (id: Id?, name: JSString, levels: [Id]) {
        var object = try ObjectDecoder(value, path: .root)
        let result = (
            id: try object.idIfPresent("id"), name: try object.string("name"),
            levels: try object.ids("levels")
        )
        try object.finish()
        return result
    }

    static func step(_ value: JSONValue) throws -> SourceFilterStep {
        switch try readString(value).string {
        case "extract": return .extract
        case "dataSource": return .dataSource
        default: throw SpecDecodingError(path: .root, message: "unknown step")
        }
    }

    /// `nil` when the call isn't one the scripts know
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
        case "removeSheet":
            return try removeSheet(workbook, id(args[0]))
        case "setMarkType":
            return try setMarkType(
                workbook, id(args[0]), try MarkType(json: args[1]),
                layerId: args.count > 2 ? id(args[2]) : nil)
        case "setDateOption":
            return try setDateOption(
                workbook, id(args[0]), id(args[1]), try DateOption(json: args[2]))
        case "toggleDiscreteContinuous":
            return try toggleDiscreteContinuous(workbook, id(args[0]), id(args[1]))
        case "setSort":
            return try setSort(workbook, id(args[0]), id(args[1]), sort(args[2]))
        case "swapRowsColumns":
            return try swapRowsColumns(workbook, id(args[0]))
        case "setSheetOptions":
            return try setSheetOptions(workbook, id(args[0]), sheetOptions(args[1]))
        case "setTotals":
            return try setTotals(workbook, id(args[0]), totals(args[1]))
        case "addMeasureLayer":
            var layerId: Id?
            if args.count > 2, case .object(var options) = args[2] {
                if case .string(let text)? = options["id"] { layerId = text }
            }
            return try addMeasureLayer(workbook, id(args[0]), id(args[1]), id: layerId)
        case "addDashboard":
            return try addDashboard(workbook, args.isEmpty ? NewDashboard() : newDashboard(args[0]))
        case "addAction":
            let (given, value) = try withoutId(args[1])
            return try addAction(workbook, id(args[0]), try Action(json: value), id: given)
        case "removeAction":
            return try removeAction(workbook, id(args[0]), id(args[1]))
        case "addFilter":
            let (given, value) = try withoutId(args[1])
            return try addFilter(workbook, id(args[0]), try Filter(json: value), id: given)
        case "setFilterStage":
            return try setFilterStage(
                workbook, id(args[0]), id(args[1]), try FilterStage(json: args[2]))
        case "setFilterCondition":
            return try setFilterCondition(
                workbook, id(args[0]), id(args[1]), try FilterCondition(json: args[2]))
        case "removeFilter":
            return try removeFilter(workbook, id(args[0]), id(args[1]))
        case "addDataSourceFilter":
            let (given, value) = try withoutId(args[2])
            return try addDataSourceFilter(
                workbook, id(args[0]), step(args[1]), try SourceFilter(json: value), id: given)
        case "removeDataSourceFilter":
            return try removeDataSourceFilter(workbook, id(args[0]), id(args[1]))
        case "addCalculatedField":
            return try addCalculatedField(workbook, id(args[0]), newCalculatedField(args[1]))
        case "updateCalculatedField":
            return try updateCalculatedField(
                workbook, id(args[0]), id(args[1]), calculatedFieldChanges(args[2]))
        case "renameField":
            return try renameField(workbook, id(args[0]), id(args[1]), readString(args[2]))
        case "setDefaultAggregation":
            return try setDefaultAggregation(
                workbook, id(args[0]), id(args[1]), try Aggregation(json: args[2]))
        case "setFieldRole":
            return try setFieldRole(workbook, id(args[0]), id(args[1]), try Role(json: args[2]))
        case "addHierarchy":
            let made = try hierarchy(args[1])
            return try addHierarchy(
                workbook, id(args[0]), id: made.id, name: made.name, levels: made.levels)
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
                guard try Replay.run(call, args, on: previous) != nil else {
                    Issue.record("\(name) step \(number): no replay for \(call)")
                    continue
                }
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
            Issue.record("\(name) step \(number): no replay for \(call)")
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

    /// The web's helper tests, in the order the web names them: every helper a script calls is
    /// replayed here, and the scripts between them call all of these
    @Test func `every helper the scripts call is replayed against a golden`() throws {
        let checked = Set(try scripts.flatMap { try replay(script: $0) })
        let expected: Set<String> = [
            "addDataSource", "addSheet", "addFieldToShelf", "removeField", "moveField",
            "setAggregation", "renameSheet", "addParameter", "setParameterValue", "removeSheet",
            "setMarkType", "setDateOption", "toggleDiscreteContinuous", "setSort",
            "swapRowsColumns", "setSheetOptions", "setTotals", "addMeasureLayer", "addDashboard",
            "addAction", "removeAction", "addFilter", "setFilterStage", "setFilterCondition",
            "removeFilter", "addDataSourceFilter", "removeDataSourceFilter", "addCalculatedField",
            "updateCalculatedField", "renameField", "setDefaultAggregation", "setFieldRole",
            "addHierarchy",
        ]
        #expect(expected.isSubset(of: checked), "not replayed: \(expected.subtracting(checked))")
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
