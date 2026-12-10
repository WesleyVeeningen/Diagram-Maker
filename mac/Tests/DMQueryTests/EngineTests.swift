import Foundation
import Testing

@testable import DMQuery

@Suite struct EngineTests {
    @Test func `runs a query and returns typed columns`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            """
            SELECT 1::TINYINT AS a, 40000000000::BIGINT AS b, 2.5::DOUBLE AS c,
                   12.345::DECIMAL(18,3) AS d, 'héllo' AS e, DATE '2024-02-29' AS f,
                   TIMESTAMP '2024-02-29 13:05:09' AS g, true AS h
            """)
        #expect(result.rowCount == 1)
        #expect(result.columns.map(\.name) == ["a", "b", "c", "d", "e", "f", "g", "h"])
        #expect(
            result.columns.map(\.sqlType) == [
                "TINYINT", "BIGINT", "DOUBLE", "DECIMAL(18,3)", "VARCHAR", "DATE", "TIMESTAMP",
                "BOOLEAN",
            ])
        #expect(result.columns[0].data == .int64([1]))
        #expect(result.columns[1].data == .int64([40_000_000_000]))
        #expect(result.columns[2].data == .double([2.5]))
        #expect(result.columns[3].data == .decimal(unscaled: [12345], scale: 3))
        #expect(result.columns[3].text(at: 0) == "12.345")
        #expect(result.columns[4].text(at: 0) == "héllo")
        #expect(result.columns[5].data == .date([19782]))  // 2024-02-29
        #expect(result.columns[6].data == .timestamp([1_709_211_909_000_000]))
        #expect(result.columns[7].data == .boolean([true]))
    }

    @Test func `keeps nulls in a validity bitmap`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            "SELECT CASE WHEN i % 3 = 0 THEN NULL ELSE i END AS v FROM range(130) t(i)")
        let column = try #require(result.columns.first)
        #expect(result.rowCount == 130)
        #expect(column.validity.nullCount == 44)
        #expect(!column.isValid(0))
        #expect(column.isValid(1))
        #expect(!column.isValid(129))
        guard case .int64(let values) = column.data else { throw ColumnMismatch() }
        #expect(values[1] == 1 && values[128] == 128)
    }

    @Test func `a null string reads as empty text and is marked null`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            "SELECT * FROM (VALUES ('a'), (NULL), ('b')) t(v) ORDER BY v NULLS FIRST")
        let column = try #require(result.columns.first)
        guard case .string(let buffer) = column.data else { throw ColumnMismatch() }
        #expect(!column.isValid(0))
        #expect(buffer[0] == "")
        #expect(column.text(at: 0) == nil)
        #expect(buffer[1] == "a" && buffer[2] == "b")

        let allNull = try await engine.run("SELECT NULL::VARCHAR AS v FROM range(3)")
        guard case .string(let empty) = allNull.columns[0].data else { throw ColumnMismatch() }
        #expect((0..<3).map { empty[$0] } == ["", "", ""])
    }

    @Test func `a column without nulls has no bitmap`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run("SELECT i FROM range(5000) t(i)")
        #expect(result.columns[0].validity.words == nil)
        #expect(result.rowCount == 5000)  // more than two chunks
    }

    @Test func `integer sums arrive as 64 bit`() async throws {
        let engine = try makeEngine()
        // SUM of a BIGINT is a HUGEINT in DuckDB
        let result = try await engine.run("SELECT SUM(i) AS total FROM range(1000) t(i)")
        #expect(result.columns[0].data == .int64([499_500]))
        // One that does not fit 64 bits becomes a double instead of wrapping
        let huge = try await engine.run("SELECT (1::HUGEINT << 100) AS big, 5::HUGEINT AS small")
        #expect(huge.columns[0].data == .double([pow(2.0, 100)]))
        #expect(huge.columns[1].data == .int64([5]))
    }

    @Test func `a decimal sum keeps its scale`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            "SELECT SUM(x) AS s FROM (VALUES (1.10::DECIMAL(18,2)), (2.25::DECIMAL(18,2))) t(x)")
        #expect(result.columns[0].data == .decimal(unscaled: [335], scale: 2))
        #expect(result.columns[0].text(at: 0) == "3.35")
    }

    @Test func `strings are a dictionary of distinct values, kept byte for byte`() async throws {
        let engine = try makeEngine()
        // The same letter precomposed and decomposed: two values, as on the web
        let result = try await engine.run(
            "SELECT * FROM (VALUES ('\u{E9}'), ('e\u{301}'), ('\u{E9}'), (NULL), ('')) t(v)")
        guard case .string(let buffer) = result.columns[0].data else { throw ColumnMismatch() }
        #expect(buffer.dictionary.count == 3)
        #expect(buffer.indices[0] == buffer.indices[2])
        #expect(buffer.indices[0] != buffer.indices[1])
        #expect(result.columns[0].text(at: 3) == nil)
        #expect(result.columns[0].text(at: 4) == "")
    }

    @Test func `many distinct strings`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            "SELECT 'a long value to leave the inline form: ' || (i % 3000) AS v FROM range(20000) t(i)"
        )
        guard case .string(let buffer) = result.columns[0].data else { throw ColumnMismatch() }
        #expect(buffer.dictionary.count == 3000)
        #expect(result.columns[0].text(at: 3001) == "a long value to leave the inline form: 1")
    }

    @Test func `other timestamp precisions come as microseconds`() async throws {
        let engine = try makeEngine()
        let result = try await engine.run(
            """
            SELECT TIMESTAMP_S '2024-02-29 13:05:09' AS s, TIMESTAMP_MS '2024-02-29 13:05:09.5' AS ms,
                   TIMESTAMP_NS '2024-02-29 13:05:09.000001999' AS ns
            """)
        #expect(result.columns[0].data == .timestamp([1_709_211_909_000_000]))
        #expect(result.columns[1].data == .timestamp([1_709_211_909_500_000]))
        #expect(result.columns[2].data == .timestamp([1_709_211_909_000_001]))
    }

    @Test func `a type with no buffer is a typed error`() async throws {
        let engine = try makeEngine()
        await #expect(throws: DuckDBError.unsupportedColumnType(column: "t", type: "TIME")) {
            try await engine.run("SELECT TIME '12:00:00' AS t")
        }
        // The fix the message suggests works
        let result = try await engine.run("SELECT TIME '12:00:00'::VARCHAR AS t")
        #expect(result.columns[0].text(at: 0) == "12:00:00")
    }

    @Test func `a DuckDB error becomes a typed error with its message`() async throws {
        let engine = try makeEngine()
        do {
            _ = try await engine.run("SELECT * FROM missing_table")
            Issue.record("expected an error")
        } catch let error as DuckDBError {
            guard case .query(let message) = error else { throw error }
            #expect(message.contains("missing_table"))
        }
        // The engine is fine afterwards
        let result = try await engine.run("SELECT 1 AS one")
        #expect(result.columns[0].data == .int64([1]) || result.columns[0].data == .int64([1]))
    }

    @Test func `statements that return nothing work`() async throws {
        let engine = try makeEngine()
        _ = try await engine.run("CREATE TABLE t AS SELECT * FROM range(10) r(i)")
        let result = try await engine.run("SELECT count(*) AS n FROM t")
        #expect(result.columns[0].data == .int64([10]))
    }

    @Test func `connections see each other's tables`() async throws {
        let engine = try DuckDBEngine(connections: 3)
        _ = try await engine.run("CREATE TABLE shared AS SELECT 7 AS x")
        // Several different statements so they spread over the connections
        for index in 0..<6 {
            let result = try await engine.run("SELECT x + \(index) AS y FROM shared")
            #expect(result.columns[0].data == .int64([Int64(7 + index)]))
        }
    }

    @Test func `different statements run in parallel on different connections`() async throws {
        let engine = try DuckDBEngine(connections: 4)
        let clock = ContinuousClock()
        let slow =
            "SELECT count(*) FROM range(2000) a, range(20000) b WHERE (a.range * b.range) % 7 = 3"
        let single = try await clock.measure { _ = try await engine.run(slow + " AND 1 = 1") }
        let all = try await clock.measure {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for index in 0..<4 {
                    group.addTask { _ = try await engine.run(slow + " AND \(index) = \(index)") }
                }
                try await group.waitForAll()
            }
        }
        // Four at once take much less than four in a row
        #expect(all < single * 3)
    }

    @Test func `the same SQL in flight shares one result`() async throws {
        let engine = try makeEngine()
        let sql =
            "SELECT count(*) AS n FROM range(3000) a, range(3000) b WHERE (a.range + b.range) % 5 = 0"
        async let first = engine.run(sql)
        async let second = engine.run(sql)
        let (a, b) = try await (first, second)
        #expect(a.columns == b.columns)
        // One execution: both callers got the very same timing
        #expect(a.elapsed == b.elapsed)
    }

    @Test func `blocking work stays off the main actor`() async throws {
        let engine = try makeEngine()
        let slow =
            "SELECT count(*) FROM range(4000) a, range(20000) b WHERE (a.range * b.range) % 7 = 3"
        let query = Task { try await engine.run(slow) }
        try await Task.sleep(for: .milliseconds(30))
        let clock = ContinuousClock()
        let hop = await clock.measure { await MainActor.run {} }
        #expect(hop < .milliseconds(20))
        _ = try await query.value
    }

    @Test func `a closed engine refuses queries`() async throws {
        let engine = try makeEngine()
        let folder = engine.workingFolder
        await engine.close()
        await #expect(throws: DuckDBError.closed) { try await engine.run("SELECT 1") }
        #expect(!FileManager.default.fileExists(atPath: folder.path))
    }
}

struct ColumnMismatch: Error {}
