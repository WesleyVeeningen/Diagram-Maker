import DMCore
import Foundation
import Testing

@testable import DMSpec

private let cases = Fixtures.files(in: "fixtures/spec/diagnostics", suffix: ".dmw")

/// `diagnostics/<name>.dmw` is the workbook, `<name>.json` the exact output of the web's `validate()`
private func expectedDiagnostics(_ name: String) throws -> [Diagnostic] {
    guard case .object(let golden) = try Fixtures.json("fixtures/spec/diagnostics/\(name).json"),
        case .array(let list)? = golden["diagnostics"]
    else {
        Issue.record("\(name).json has no diagnostics")
        return []
    }
    return try list.map { raw in
        guard case .object(let item) = raw, case .string(let severity)? = item["severity"],
            case .string(let message)? = item["message"], case .array(let steps)? = item["path"]
        else { throw SpecDecodingError(path: .root, message: "malformed diagnostic") }
        let path = JSONPath(
            try steps.map { step in
                switch step {
                case .string(let key): .key(key)
                case .number(let number): .index(Int(number))
                default: throw SpecDecodingError(path: .root, message: "malformed path")
                }
            })
        return Diagnostic(
            severity: try #require(Diagnostic.Severity(rawValue: severity.string)),
            message: message.string, path: path)
    }
}

@Suite struct ValidateGoldenTests {
    @Test func `the diagnostics corpus is where the tests expect it`() {
        #expect(cases.count >= 17)
    }

    @Test(arguments: cases)
    func `validate gives the web's diagnostics, in the web's order`(file: String) throws {
        let name = String(file.dropLast(".dmw".count))
        let workbook = try Workbook(json: try Fixtures.json("fixtures/spec/diagnostics/\(file)"))
        let expected = try expectedDiagnostics(name)
        let actual = validate(workbook)
        // The same path is spelled the same way in both apps
        #expect(
            actual.map { "\($0.severity.rawValue) \($0.path.steps) \($0.message)" }
                == expected.map { "\($0.severity.rawValue) \($0.path.steps) \($0.message)" },
            "\(name)")
        #expect(actual == expected)
    }

    @Test(arguments: Fixtures.files(in: "fixtures/spec/valid"))
    func `a valid workbook has no errors`(file: String) throws {
        let workbook = try Workbook(json: try Fixtures.json("fixtures/spec/valid/\(file)"))
        #expect(validate(workbook).filter { $0.severity == .error }.isEmpty)
    }
}
