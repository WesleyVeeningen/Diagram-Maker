import DMCore
import Foundation
import Testing

@testable import DMSpec

// Ports of src/spec/migrate.test.ts. The registry is the real one (empty while 1 is the only
// version); the migrations below are made up, to show how a real one plugs in.

private func raw(_ file: String = "example-ex1") throws -> JSONValue {
    try Fixtures.json("fixtures/spec/valid/\(file).dmw")
}

private func record(_ value: JSONValue) -> OrderedRecord<JSONValue> {
    guard case .object(let record) = value else { fatalError("not an object") }
    return record
}

private func withoutVersion(_ value: JSONValue) -> JSONValue {
    var copy = record(value)
    copy["version"] = nil
    return .object(copy)
}

private func message(_ body: () throws -> Void) -> String? {
    do {
        try body()
        return nil
    } catch let error as MigrationError {
        return error.message
    } catch {
        return "\(error)"
    }
}

@Suite struct MigrateTests {
    @Test func `a current file opens as is`() throws {
        #expect(currentVersion == 1)
        #expect(migrations.isEmpty)
        let value = try raw()
        #expect(try migrate(value) == Workbook(json: value))
    }

    @Test func `a file from a newer app is refused`() throws {
        var newer = record(try raw())
        newer["version"] = .number(2)
        #expect(
            message { _ = try migrate(.object(newer)) }
                == "This workbook was saved by a newer version (file version 2, this app reads up to 1)"
        )
    }

    @Test func `things that are not workbooks are refused`() {
        #expect(message { _ = try migrate(.null) } == "A workbook must be a JSON object")
        #expect(message { _ = try migrate(.array([])) } == "A workbook must be a JSON object")
        let bad: [(JSONValue, String)] = [
            (.string("one"), "\"one\""), (.number(1.5), "\"1.5\""), (.number(-1), "\"-1\""),
            (.null, "\"null\""), (.bool(true), "\"true\""),
            (.array([.number(1), .number(2)]), "\"1,2\""),
            (.object(OrderedRecord()), "\"[object Object]\""),
        ]
        for (version, shown) in bad {
            var object = OrderedRecord<JSONValue>()
            object["version"] = version
            #expect(
                message { _ = try migrate(.object(object)) }
                    == "\(shown) is not a valid workbook version")
        }
    }

    @Test func `the message says which part of the file is wrong`() throws {
        var text = try Fixtures.text("fixtures/spec/valid/example-ex1.dmw")
        let range = try #require(text.range(of: "\"aggregation\": \"sum\""))
        text.replaceSubrange(range, with: "\"aggregation\": \"total\"")
        let error = message { _ = try migrate(try JSONParser.parse(text)) }
        #expect(error?.hasPrefix("The workbook doesn't match the spec: ") == true)
        #expect(error?.contains("aggregation") == true)
    }

    @Test func `a file without a version is version 0, which needs a migration`() throws {
        #expect(
            message { _ = try migrate(withoutVersion(try raw())) }
                == "No migration from version 0")
    }

    // MARK: a v0 to v1 migration

    /// Pretend v0 files stored shelves as `shelves.rows` / `shelves.columns` and had no version
    private static let v0ToV1 = Migration(
        from: 0, to: 1,
        up: { old in
            var root = record(old)
            root["version"] = .number(1)
            guard case .array(let sheets)? = root["sheets"] else { return old }
            root["sheets"] = .array(
                sheets.map { sheet in
                    var copy = record(sheet)
                    guard case .object(let shelves)? = copy["shelves"] else { return sheet }
                    copy["shelves"] = nil
                    copy["rows"] = shelves["rows"]
                    copy["columns"] = shelves["columns"]
                    return .object(copy)
                })
            return .object(root)
        })

    private func v0File() throws -> JSONValue {
        var root = record(withoutVersion(try raw()))
        guard case .array(let sheets)? = root["sheets"] else { fatalError() }
        root["sheets"] = .array(
            sheets.map { sheet in
                var copy = record(sheet)
                var shelves = OrderedRecord<JSONValue>()
                shelves["rows"] = copy["rows"]
                shelves["columns"] = copy["columns"]
                copy["rows"] = nil
                copy["columns"] = nil
                copy["shelves"] = .object(shelves)
                return .object(copy)
            })
        return .object(root)
    }

    @Test func `a migration lifts an old file to the current version`() throws {
        #expect(try migrate(v0File(), registry: [Self.v0ToV1]) == Workbook(json: try raw()))
    }

    @Test func `a migration that skips a version is refused`() throws {
        var skipping = Self.v0ToV1
        skipping.to = 2
        #expect(
            message { _ = try migrate(try v0File(), registry: [skipping]) }
                == "Migration from 0 must go to 1")
    }

    @Test func `the result is still checked against the spec`() throws {
        let broken = Migration(
            from: 0, to: 1,
            up: { old in
                var root = record(old)
                root["version"] = .number(1)
                return .object(root)
            })
        let error = message { _ = try migrate(try v0File(), registry: [broken]) }
        #expect(error?.hasPrefix("The workbook doesn't match the spec") == true)
    }

    // MARK: hooks

    /// Pretend v0 called a list filter `in` and hand-picked set members `pick`
    private static let hooks = Migration(
        from: 0, to: 1,
        up: { old in
            var root = record(old)
            root["version"] = .number(1)
            return .object(root)
        },
        filter: { filter in
            var copy = record(filter)
            guard case .object(var condition)? = copy["condition"],
                condition["kind"] == .string("in")
            else { return filter }
            condition["kind"] = .string("list")
            copy["condition"] = .object(condition)
            return .object(copy)
        },
        setDefinition: { definition in
            let copy = record(definition)
            guard copy["kind"] == .string("pick") else { return definition }
            var fixed = OrderedRecord<JSONValue>()
            fixed["kind"] = .string("fixed")
            fixed["members"] = copy["values"]
            return .object(fixed)
        })

    /// Renames every `list` filter condition to `in` and every `fixed` set to `pick`, wherever the
    /// current version keeps them
    /// Data source filters are another shape that a hook does not see (a migration lifts them in
    /// `up`), so they keep their spelling here.
    private func oldSpelling(_ value: JSONValue, key: String = "", inSourceFilters: Bool = false)
        -> JSONValue
    {
        switch value {
        case .array(let items):
            return .array(
                items.map { oldSpelling($0, key: key, inSourceFilters: inSourceFilters) })
        case .object(let object):
            var copy = OrderedRecord<JSONValue>()
            for entry in object {
                let name = entry.key.string
                copy[entry.key] = oldSpelling(
                    entry.value, key: name,
                    inSourceFilters: inSourceFilters || name == "extractFilters"
                        || name == "dataSourceFilters")
            }
            if key == "condition", !inSourceFilters, object["kind"] == .string("list") {
                copy["kind"] = .string("in")
            }
            if object["kind"] == .string("fixed"), object["members"] != nil, key != "condition" {
                copy["kind"] = .string("pick")
                copy["values"] = object["members"]
                copy["members"] = nil
            }
            return .object(copy)
        default:
            return value
        }
    }

    @Test func `hooks lift sheet filters, point filters and point set members`() throws {
        let current = try raw("everything-dashboard")
        let old = withoutVersion(oldSpelling(current))
        #expect(old != withoutVersion(current), "the fixture has something to lift")

        var withoutFilterHook = Self.hooks
        withoutFilterHook.filter = nil
        #expect(message { _ = try migrate(old, registry: [withoutFilterHook]) } != nil)

        var withoutSetHook = Self.hooks
        withoutSetHook.setDefinition = nil
        #expect(message { _ = try migrate(old, registry: [withoutSetHook]) } != nil)

        let lifted = try migrate(old, registry: [Self.hooks])
        #expect(lifted == (try Workbook(json: current)))
    }
}
