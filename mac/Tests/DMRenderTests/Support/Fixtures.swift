import DMCore
import Foundation

/// Where the shared corpus lives: `fixtures/` at the root of the repository, which the web
/// side writes (`pnpm golden`) and this suite only reads.
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, Support, DMRenderTests, Tests, mac
        for _ in 0..<5 { url.deleteLastPathComponent() }
        return url
    }()

    static func url(_ path: String) -> URL {
        root.appending(path: path)
    }

    static func text(_ path: String) throws -> String {
        String(decoding: try Data(contentsOf: url(path)), as: UTF8.self)
    }

    static func json(_ path: String) throws -> JSONValue {
        try JSONParser.parse(try text(path))
    }

    /// File names in a folder of the corpus, sorted, filtered by a suffix
    static func files(in folder: String, suffix: String = ".json") -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url(folder).path)) ?? []
        return names.filter { $0.hasSuffix(suffix) }.sorted()
    }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        if case .object(let record) = self { return record[JSString(key)] }
        return nil
    }

    var array: [JSONValue]? {
        if case .array(let items) = self { return items }
        return nil
    }

    var text: String? {
        if case .string(let value) = self { return value.string }
        return nil
    }

    var number: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var flag: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var isNull: Bool {
        if case .null = self { return true }
        return false
    }
}

func object(_ pairs: [(String, JSONValue)]) -> JSONValue {
    .object(OrderedRecord(pairs.map { (JSString($0.0), $0.1) }))
}

func num(_ value: Double) -> JSONValue { .number(value) }
func str(_ value: String) -> JSONValue { .string(JSString(value)) }
