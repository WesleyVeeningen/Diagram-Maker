import DMCompiler
import DMSpec
import Testing

@testable import DMSession

/// A query that answers when the test says so, and reports whether it was cancelled
@MainActor
final class HeldQuery {
    private var gates: [CheckedContinuation<Void, Never>] = []
    private(set) var started = 0
    private(set) var cancelled = 0

    func run(rows: Int) -> () async throws -> MarkTable {
        { [self] in
            started += 1
            await withCheckedContinuation { gates.append($0) }
            if Task.isCancelled {
                cancelled += 1
                throw CancellationError()
            }
            return MarkTable(
                columns: [ResultColumn(name: "n", data: .number([Double(rows)]))], rowCount: 1)
        }
    }

    /// Lets every held run answer
    func release() {
        let waiting = gates
        gates.removeAll()
        for gate in waiting { gate.resume() }
    }
}

/// Turns of the main actor, so tasks started above get to run up to their next suspension
func yieldTurns(_ count: Int = 20) async {
    for _ in 0..<count { await Task.yield() }
}

/// Port of src/ui/dashboard/queryCache.test.ts
@MainActor @Suite struct SharedQueriesTests {
    let key = ResultCache.Key(dataSource: ordersDataSource, generation: 1, sql: "SELECT 1")

    @Test func `views asking for the same query wait for one run`() async throws {
        let shared = SharedQueries()
        let held = HeldQuery()
        var remembered = 0
        let a = Task {
            try await shared.table(for: key, run: held.run(rows: 1)) { _ in remembered += 1 }
        }
        let b = Task {
            try await shared.table(for: key, run: held.run(rows: 2)) { _ in remembered += 1 }
        }
        await yieldTurns()
        #expect(shared.runs == 1 && held.started == 1)
        held.release()
        #expect(try await a.value.rowCount == 1)
        #expect(try await b.value.columns[0].scalar(at: 0) == .number(1))
        #expect(remembered == 1)
        #expect(shared.inFlight == 0)
    }

    @Test func `a view that stops waiting leaves at once, and the run goes on for the others`()
        async throws
    {
        let shared = SharedQueries()
        let held = HeldQuery()
        let leaving = Task { try await shared.table(for: key, run: held.run(rows: 1)) { _ in } }
        let staying = Task { try await shared.table(for: key, run: held.run(rows: 1)) { _ in } }
        await yieldTurns()
        leaving.cancel()
        await #expect(throws: CancellationError.self) { try await leaving.value }
        #expect(shared.inFlight == 1, "someone still waits for it")
        held.release()
        #expect(try await staying.value.rowCount == 1)
        #expect(held.cancelled == 0)
    }

    @Test func `the last view out cancels the run, and the next ask starts a fresh one`()
        async throws
    {
        let shared = SharedQueries()
        let held = HeldQuery()
        var remembered: [Double] = []
        let remember: (MarkTable) -> Void = { table in
            if case .number(let n) = table.columns[0].scalar(at: 0) { remembered.append(n) }
        }
        let first = Task {
            try await shared.table(for: key, run: held.run(rows: 1), remember: remember)
        }
        await yieldTurns()
        first.cancel()
        await #expect(throws: CancellationError.self) { try await first.value }
        #expect(shared.inFlight == 0)

        // A new ask joins nothing: it starts its own run
        let second = Task {
            try await shared.table(for: key, run: held.run(rows: 2), remember: remember)
        }
        await yieldTurns()
        #expect(shared.runs == 2 && shared.inFlight == 1)

        // The cancelled run settles late: it must not drop the run that replaced it, and its
        // rows are not remembered
        held.release()
        let table = try await second.value
        #expect(table.columns[0].scalar(at: 0) == .number(2))
        #expect(held.cancelled == 1)
        #expect(remembered == [2])
        #expect(shared.inFlight == 0)
    }

    @Test func `a view cancelled before it asks never starts a run`() async throws {
        let shared = SharedQueries()
        let held = HeldQuery()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await shared.table(for: key, run: held.run(rows: 1)) { _ in }
        }
        await #expect(throws: CancellationError.self) { try await task.value }
        #expect(shared.runs == 0)
    }
}
