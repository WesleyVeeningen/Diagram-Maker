import Foundation
import Testing

@testable import DMQuery

@Suite struct LockdownTests {
    @Test func `a file outside the working folder cannot be read`() async throws {
        let engine = try makeEngine()
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_csv('/etc/hosts')")
        }
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_text('/etc/hosts')")
        }
        // The message says why, so a crafted workbook shows a real error
        do {
            _ = try await engine.run("SELECT * FROM read_text('/etc/hosts')")
        } catch let error as DuckDBError {
            #expect(error.description.lowercased().contains("permission"))
        }
    }

    @Test func `a URL cannot be read`() async throws {
        let engine = try makeEngine()
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_csv('https://example.com/data.csv')")
        }
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_parquet('https://example.com/data.parquet')")
        }
    }

    @Test func `a write outside the working folder fails`() async throws {
        let engine = try makeEngine()
        let outside = FileManager.default.temporaryDirectory
            .appendingPathComponent("dm-lockdown-\(UUID().uuidString).csv")
        defer { try? FileManager.default.removeItem(at: outside) }
        await #expect(throws: DuckDBError.self) {
            try await engine.run("COPY (SELECT 1 AS x) TO '\(outside.path)' (FORMAT csv)")
        }
        #expect(!FileManager.default.fileExists(atPath: outside.path))
    }

    @Test func `the lockdown cannot be undone from SQL`() async throws {
        let engine = try makeEngine()
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SET enable_external_access = true")
        }
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SET allowed_directories = ['/']")
        }
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_text('/etc/hosts')")
        }
    }

    @Test func `the working folder itself is readable`() async throws {
        let engine = try makeEngine()
        let inside = engine.workingFolder.appendingPathComponent("inside.csv")
        try "a,b\n1,2\n".write(to: inside, atomically: true, encoding: .utf8)
        let result = try await engine.run("SELECT * FROM read_csv('\(inside.path)')")
        #expect(result.rowCount == 1)
        // ... but not a sibling folder that only shares the name's start
        let sibling = engine.workingFolder.path + "-sibling"
        try FileManager.default.createDirectory(atPath: sibling, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: sibling) }
        try "a\n1\n".write(toFile: sibling + "/x.csv", atomically: true, encoding: .utf8)
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM read_csv('\(sibling)/x.csv')")
        }
    }

    @Test func `spilling works inside the folder`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            "SELECT count(*) FROM (SELECT i, i % 7 AS g FROM range(300000) t(i) ORDER BY g, i DESC)"
        )
        #expect(result.columns[0].data == .int64([300_000]))
    }
}
