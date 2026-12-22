import CDuckDB
import Dispatch
import Foundation
import Synchronization

extension DuckDatabase: @unchecked Sendable {}

/// Lets a task cancel a query that is already running (or about to), from any thread.
///
/// `duckdb_interrupt` stops the statement the connection is running right now. A call that
/// lands just before the statement starts is lost, so while a cancelled query is still going
/// the interrupt is repeated every few milliseconds until the worker reports it finished.
final class CancelGate: Sendable {
    private struct State {
        var cancelled = false
        var running = false
        var finished = false
    }

    private let state = Mutex(State())

    /// The worker, before it starts the statement. False when the task was cancelled while the
    /// statement was waiting, so it must not run.
    func begin() -> Bool {
        state.withLock { state in
            if state.cancelled { return false }
            state.running = true
            return true
        }
    }

    /// The worker, after the statement ended. True when the task was cancelled meanwhile.
    @discardableResult
    func finish() -> Bool {
        state.withLock { state in
            state.running = false
            state.finished = true
            return state.cancelled
        }
    }

    /// The task was cancelled (from the cancellation handler, on any thread)
    func cancel(_ handle: InterruptHandle) {
        state.withLock { $0.cancelled = true }
        guard interruptIfRunning(handle) else { return }
        // A repeat on a plain Dispatch queue: sleeping here must not occupy the cooperative pool
        DispatchQueue.global(qos: .userInitiated).async {
            while self.interruptIfRunning(handle) { usleep(2000) }
        }
    }

    /// Interrupts while the statement runs. Returns whether it is still worth repeating.
    private func interruptIfRunning(_ handle: InterruptHandle) -> Bool {
        state.withLock { state in
            guard state.running, !state.finished else { return false }
            handle.interrupt()
            return true
        }
    }
}

/// One DuckDB connection with a thread of its own.
///
/// DuckDB calls block until the query is done. An actor whose executor is a private serial
/// queue runs them there: never on the main actor and never on the cooperative pool that
/// async code shares. One queue per connection also means a dashboard's sheets, on different
/// connections, query in parallel.
actor ConnectionWorker {
    private let queue: DispatchSerialQueue
    private let connection: DuckConnection
    nonisolated let interruptHandle: InterruptHandle

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    init(database: borrowing DuckDatabase, label: String) throws {
        queue = DispatchSerialQueue(label: label, qos: .userInitiated)
        connection = try DuckConnection(database: database)
        interruptHandle = connection.interruptHandle
    }

    /// Runs one statement and reads its whole result. Synchronous on purpose: an actor method
    /// without an `await` is not interrupted by other work on the actor.
    func run(_ sql: String, gate: CancelGate) throws -> QueryResult {
        guard gate.begin() else { throw CancellationError() }
        let clock = ContinuousClock()
        let start = clock.now
        let columns: [Column]
        do {
            var result = try connection.query(sql)
            columns = try result.readColumns()
        } catch {
            // A statement stopped by `duckdb_interrupt` fails with DuckDB's own message
            if gate.finish() { throw CancellationError() }
            throw error
        }
        gate.finish()
        return QueryResult(
            columns: columns, rowCount: columns.first?.rowCount ?? 0, elapsed: clock.now - start)
    }

    /// Appends a batch to a table through DuckDB's appender (Appender.swift), on this
    /// connection's thread. A batch is small, so it isn't interrupted: the task is checked first.
    func append(_ batch: AppendBatch, to table: String) throws {
        try Task.checkCancellation()
        var appender = try DuckAppender(connection: connection, table: table)
        try appender.append(batch)
    }
}
