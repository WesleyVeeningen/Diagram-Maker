import Foundation
import Testing

@testable import DMQuery

/// Risk R12: a cancelled query must stop quickly, and the engine must keep working.
@Suite struct CancellationTests {
    /// Billions of rows: runs for minutes if nobody stops it
    static let crossJoin =
        "SELECT count(*) FROM range(100000) a, range(100000) b WHERE (a.range * b.range) % 7 = 3"

    /// The task, started and given time to be running inside DuckDB
    private func startLongQuery(_ engine: DuckDBEngine, sql: String = crossJoin) async throws
        -> Task<QueryResult, any Error>
    {
        let task = Task { try await engine.run(sql) }
        try await Task.sleep(for: .milliseconds(150))
        return task
    }

    @Test func `cancelling a long cross join stops it within 50 ms`() async throws {
        let engine = try makeEngine()
        let task = try await startLongQuery(engine)
        let clock = ContinuousClock()
        let start = clock.now
        task.cancel()
        let outcome = await task.result
        let elapsed = clock.now - start
        print("CANCEL: cross join stopped \(elapsed.milliseconds) ms after cancel()")
        #expect(throws: CancellationError.self) { try outcome.get() }
        #expect(elapsed < .milliseconds(50))

        // The engine still answers
        let after = try await engine.run("SELECT 42 AS answer")
        #expect(after.columns[0].data == .int64([42]))
    }

    @Test func `the connection that was interrupted works again`() async throws {
        // One connection, so the next statement is on the one that was interrupted
        let engine = try DuckDBEngine(connections: 1)
        for _ in 0..<3 {
            let task = try await startLongQuery(engine)
            task.cancel()
            _ = await task.result
            let after = try await engine.run("SELECT sum(i) AS s FROM range(100) t(i)")
            #expect(after.columns[0].data == .int64([4950]))
        }
    }

    @Test func `a task cancelled before it starts never runs`() async throws {
        let engine = try DuckDBEngine(connections: 1)
        let blocker = try await startLongQuery(engine)
        // Queued behind the long query on the only connection
        let queued = Task { try await engine.run("SELECT 1 AS never") }
        try await Task.sleep(for: .milliseconds(20))
        queued.cancel()
        blocker.cancel()
        let outcome = await queued.result
        #expect(throws: CancellationError.self) { try outcome.get() }
        _ = await blocker.result
        let after = try await engine.run("SELECT 2 AS two")
        #expect(after.columns[0].data == .int64([2]))
    }

    @Test func `a caller already cancelled throws at once`() async throws {
        let engine = try makeEngine()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await engine.run("SELECT 1")
        }
        let outcome = await task.result
        #expect(throws: CancellationError.self) { try outcome.get() }
    }

    @Test func `one caller cancelling does not cancel a query another still waits for`()
        async throws
    {
        let engine = try makeEngine()
        let sql =
            "SELECT count(*) AS n FROM range(8000) a, range(8000) b WHERE (a.range + b.range) % 5 = 0"
        let patient = Task { try await engine.run(sql) }
        let impatient = Task { try await engine.run(sql) }
        try await Task.sleep(for: .milliseconds(20))
        impatient.cancel()
        let cancelled = await impatient.result
        #expect(throws: CancellationError.self) { try cancelled.get() }
        let result = try await patient.value
        #expect(result.rowCount == 1)
    }

    @Test func `the last caller cancelling stops the shared query`() async throws {
        let engine = try makeEngine()
        let first = Task { try await engine.run(Self.crossJoin) }
        let second = Task { try await engine.run(Self.crossJoin) }
        try await Task.sleep(for: .milliseconds(150))
        let clock = ContinuousClock()
        let start = clock.now
        first.cancel()
        second.cancel()
        _ = await first.result
        _ = await second.result
        #expect(clock.now - start < .milliseconds(200))
        let after = try await engine.run("SELECT 1 AS one")
        #expect(after.rowCount == 1)
    }

    @Test func `closing the engine stops running queries`() async throws {
        let engine = try makeEngine()
        let task = try await startLongQuery(engine)
        let clock = ContinuousClock()
        let start = clock.now
        await engine.close()
        #expect(clock.now - start < .milliseconds(500))
        let outcome = await task.result
        #expect(throws: CancellationError.self) { try outcome.get() }
    }
}

extension Duration {
    var milliseconds: Double {
        Double(components.seconds) * 1000 + Double(components.attoseconds) / 1e15
    }
}
