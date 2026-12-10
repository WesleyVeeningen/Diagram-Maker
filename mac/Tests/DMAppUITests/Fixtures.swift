import DMCore
import DMSpec
import DMWorkbook
import Foundation
import Testing

/// The shared corpus at the root of the repository, which the web side writes and this suite
/// only reads
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, DMAppUITests, Tests, mac
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()

    static func url(_ path: String) -> URL {
        root.appending(path: path)
    }

    static func json(_ path: String) throws -> JSONValue {
        try JSONParser.parse(String(decoding: try Data(contentsOf: url(path)), as: UTF8.self))
    }

    static func workbook(_ name: String) throws -> Workbook {
        let data = try Data(contentsOf: url("fixtures/spec/valid/\(name).dmw"))
        return try #require(openWorkbook(data: data).workbook, "\(name) does not open")
    }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    var stringValue: String? {
        if case .string(let string) = self { return string.string }
        return nil
    }

    var numberValue: Double? {
        if case .number(let number) = self { return number }
        return nil
    }

    var arrayValue: [JSONValue] {
        if case .array(let array) = self { return array }
        return []
    }
}
