import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMCompiler

/// Where the shared corpus lives: `fixtures/` at the root of the repository, which the web side
/// writes (`pnpm golden`) and this suite only reads.
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, DMCompilerTests, Tests, mac: then fixtures/ next to mac/
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url.appending(path: "fixtures")
    }()

    static func url(_ path: String) -> URL {
        root.appending(path: path)
    }

    static func json(_ path: String) throws -> JSONValue {
        let data = try Data(contentsOf: url(path))
        return try JSONParser.parse(String(decoding: data, as: UTF8.self))
    }

    /// The case names (file names without `.json`) in a folder of the corpus, sorted
    static func cases(in folder: String) -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url(folder).path)) ?? []
        return names.filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }.sorted()
    }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        guard case .object(let record) = self else { return nil }
        return record[key]
    }

    var array: [JSONValue]? {
        guard case .array(let items) = self else { return nil }
        return items
    }

    var text: String? {
        guard case .string(let value) = self else { return nil }
        return value.string
    }
}

/// One compile golden: the sheet and data source it ran on, and what the web code wrote
struct CompileCase {
    var name: String
    var sheet: Sheet
    var dataSource: DataSource
    var options: CompileOptions
    var result: JSONValue
    var sheetJSON: JSONValue

    init(name: String) throws {
        let golden = try Fixtures.json("golden/compile/\(name).json")
        self.name = name
        let input = try #require(golden["input"])
        sheetJSON = try #require(input["sheet"])
        sheet = try Sheet(json: sheetJSON)
        dataSource = try DataSource(json: #require(input["dataSource"]))
        let options = try #require(golden["options"])
        let parameters = try #require(options["parameters"]?.array).map { try Parameter(json: $0) }
        self.options = CompileOptions(
            source: options["source"]?.text, now: options["now"]?.text, parameters: parameters)
        result = try #require(golden["result"])
    }
}
