import CryptoKit
import DMCore
import Foundation
import Testing

/// The Swift model is written by hand against `src/spec/workbook.schema.json`, which the web
/// generates from its zod schemas. `schema.lock` holds the SHA-256 of the schema the model was
/// written against; this test fails when the schema in the repository is another one.
@Suite struct SchemaLockTests {
    private static let schemaPath = "src/spec/workbook.schema.json"

    @Test func `the schema is the one the Swift model was written against`() throws {
        let lock = try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(
                path: "schema.lock"), encoding: .utf8)
        let locked = try #require(
            lock.split(whereSeparator: \.isWhitespace).first.map(String.init),
            "schema.lock is empty")

        let schema = try Data(contentsOf: Fixtures.url(Self.schemaPath))
        let actual = SHA256.hash(data: schema).map { String(format: "%02x", $0) }.joined()

        #expect(
            actual == locked,
            """
            \(Self.schemaPath) changed since the Swift model was written against it.
              locked: \(locked)
              actual: \(actual)

            What to do (docs/mac/architecture.md §5.1 and §5.5):
              1. Update the Swift model in mac/Sources/DMSpec to match the schema change
                 (a new key, a new union branch, a changed constraint).
              2. Add or extend a file in fixtures/spec that uses the change, and run `pnpm golden`.
              3. Run the Mac tests until the whole corpus opens and saves to the same bytes.
              4. Bump the lock: shasum -a 256 \(Self.schemaPath) > mac/Tests/DMSpecTests/schema.lock
            """)
    }

    @Test func `the lock file names a SHA-256`() throws {
        let lock = try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(
                path: "schema.lock"), encoding: .utf8)
        let hash = try #require(lock.split(whereSeparator: \.isWhitespace).first)
        #expect(hash.count == 64)
        #expect(hash.allSatisfy { $0.isHexDigit && !$0.isUppercase })
    }

    /// A cheap guard next to the hash: every named definition in the schema has a Swift type of
    /// the same name (`Id` is a typealias for `JSString`).
    @Test func `every definition in the schema has a Swift type`() throws {
        let schema = try Fixtures.json(Self.schemaPath)
        guard case .object(let root) = schema, case .object(let definitions)? = root["$defs"] else {
            Issue.record("the schema has no $defs")
            return
        }
        let sources = Fixtures.root.appending(path: "mac/Sources/DMSpec")
        let files = try FileManager.default.contentsOfDirectory(atPath: sources.path)
            .filter { $0.hasSuffix(".swift") }
        let code = try files.map {
            try String(contentsOf: sources.appending(path: $0), encoding: .utf8)
        }
        .joined(separator: "\n")
        let declared = Set(
            code.matches(of: /(?:struct|enum|typealias)\s+(\w+)/).map { String($0.output.1) })

        #expect(definitions.count >= 60)
        for definition in definitions.keys.map(\.string) {
            #expect(
                declared.contains(definition),
                "no Swift type for the schema definition \(definition)")
        }
    }
}
