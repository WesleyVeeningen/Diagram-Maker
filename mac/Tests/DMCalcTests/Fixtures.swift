import DMCore
import DMSpec
import Foundation

@testable import DMCalc

/// Where the shared corpus lives: `fixtures/` at the root of the repository, which the web side
/// writes (`pnpm golden`) and this suite only reads.
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, DMCalcTests, Tests, mac: then fixtures/ next to mac/
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url.appending(path: "fixtures")
    }()

    static func json(_ path: String) throws -> JSONValue {
        let data = try Data(contentsOf: root.appending(path: path))
        return try JSONParser.parse(String(decoding: data, as: UTF8.self))
    }

    /// The fields and parameters the calc goldens ran in: `spec/valid/everything-data.dmw`
    static let everything: CheckEnv = {
        do {
            let workbook = try Workbook(json: json("spec/valid/everything-data.dmw"))
            return CheckEnv(
                fields: workbook.dataSources[0].fields, parameters: workbook.parameters)
        } catch {
            fatalError("Can't read everything-data.dmw: \(error)")
        }
    }()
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

    var int: Int? {
        guard case .number(let value) = self else { return nil }
        return Int(value)
    }
}

/// A diagnostic as the golden writes it
struct GoldenDiagnostic: Hashable, CustomStringConvertible {
    var severity: String
    var message: String
    var from: Int
    var to: Int

    init(_ diagnostic: CalcDiagnostic) {
        severity = diagnostic.severity.rawValue
        message = diagnostic.message
        from = diagnostic.from
        to = diagnostic.to
    }

    init(json: JSONValue) {
        severity = json["severity"]?.text ?? ""
        message = json["message"]?.text ?? ""
        from = json["from"]?.int ?? -1
        to = json["to"]?.int ?? -1
    }

    var description: String { "\(severity) \(from)..<\(to) \(message)" }
}
