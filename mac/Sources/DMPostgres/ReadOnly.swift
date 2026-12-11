import Foundation
import PostgresNIO
import Synchronization

// Running SQL on Postgres, always the same careful way (port of server/src/run.ts):
// - every transaction is `BEGIN TRANSACTION READ ONLY`, then `statement_timeout` and the output
//   settings with `set_config(…, true)`, all bound parameters
// - every statement goes through PostgresNIO's extended protocol, which takes exactly one
//   statement: `SELECT 1; DELETE …` is refused by Postgres before anything runs
// - data is only read through `DECLARE … NO SCROLL CURSOR FOR <select>` (Extract.swift), which
//   Postgres accepts for a query and nothing else, and FETCHed in chunks
// - ROLLBACK at the end, every time
// Outside a transaction only two fixed statements ever run, both with nothing typed in them:
// `pg_backend_pid()` when a connection opens and `pg_cancel_backend($1)` to stop a statement.
// A statement that outlives its deadline, or a task that is cancelled, closes the connection:
// PostgresNIO's `query` can't be cancelled otherwise.

/// Watches one connection for one transaction. When a statement runs past its deadline or the
/// task is cancelled, it closes the connection, so every call waiting on it fails at once; the
/// connection is thrown away afterwards, never reused.
final class ConnectionWatch: Sendable {
    enum Outcome: Sendable {
        case running, timedOut, cancelled
    }

    let connection: PostgresConnection
    private let outcome = Mutex<Outcome>(.running)
    private let onCancel: @Sendable () -> Void

    init(_ connection: PostgresConnection, onCancel: @escaping @Sendable () -> Void = {}) {
        self.connection = connection
        self.onCancel = onCancel
    }

    /// Still usable: neither timed out nor cancelled
    var isRunning: Bool { outcome.withLock { $0 == .running } }

    /// Runs one statement (its call and its rows), closing the connection when it outlives
    /// `deadline`
    func statement<T>(deadline: Duration, _ body: () async throws -> T) async throws -> T {
        let watchdog = Task { [self] in
            try? await Task.sleep(for: deadline)
            if !Task.isCancelled { trip(.timedOut) }
        }
        defer { watchdog.cancel() }
        do {
            return try await body()
        } catch {
            switch outcome.withLock({ $0 }) {
            case .running: throw error
            case .timedOut: throw DatabaseError(.timeout, "The database stopped answering")
            case .cancelled: throw CancellationError()
            }
        }
    }

    /// Ends the connection for `reason`, once
    func trip(_ reason: Outcome) {
        let first = outcome.withLock { outcome in
            guard outcome == .running else { return false }
            outcome = reason
            return true
        }
        guard first else { return }
        if reason == .cancelled { onCancel() }
        connection.closeNow()
    }
}

/// One read-only transaction on one connection. Only DMPostgres builds the SQL it runs.
struct Transaction: Sendable {
    let watch: ConnectionWatch
    /// How long one statement may take before the connection is given up: a little more than
    /// `statement_timeout`, which normally stops it first, inside Postgres
    let deadline: Duration
    let secrets: [String]

    /// Runs one statement and drops its rows
    func run(_ query: PostgresQuery) async throws {
        try await forEachRow(query) { _ in }
    }

    /// Runs one statement and hands each row to `body` as it arrives. PostgresNIO reads from the
    /// socket only as fast as the rows are taken.
    func forEachRow(_ query: PostgresQuery, _ body: (PostgresRow) throws -> Void) async throws {
        do {
            try await watch.statement(deadline: deadline) {
                let rows = try await watch.connection.query(query, logger: silentLogger)
                for try await row in rows { try body(row) }
            }
        } catch {
            throw queryError(error, secrets: secrets)
        }
    }
}

extension DatabaseConnection {
    /// Runs `work` in a read-only transaction whose statements each stop after `timeout`. Its
    /// connection is the transaction's alone. Cancelling the task stops the statement in Postgres
    /// too.
    nonisolated func readOnly<T: Sendable>(
        timeout: Duration, _ work: (Transaction) async throws -> T
    ) async throws -> T {
        let lease = try await checkout()
        let watch = ConnectionWatch(lease.connection) { [self] in cancelBackend(lease.pid) }
        let transaction = Transaction(
            watch: watch, deadline: timeout + .seconds(10), secrets: secrets)
        let ms = String(timeout.wholeMilliseconds)
        let idleMs = String(timeout.wholeMilliseconds * 2)
        do {
            let value = try await withTaskCancellationHandler {
                try await transaction.run("BEGIN TRANSACTION READ ONLY")
                // The values are bound: nothing is pasted into the SQL
                try await transaction.run(
                    """
                    SELECT pg_catalog.set_config('statement_timeout', \(ms), true),
                           pg_catalog.set_config('idle_in_transaction_session_timeout', \(idleMs), true),
                           pg_catalog.set_config('TimeZone', 'UTC', true),
                           pg_catalog.set_config('DateStyle', 'ISO, YMD', true),
                           pg_catalog.set_config('standard_conforming_strings', 'on', true),
                           pg_catalog.set_config('extra_float_digits', '3', true)
                    """)
                let value = try await work(transaction)
                try await transaction.run("ROLLBACK")
                return value
            } onCancel: {
                watch.trip(.cancelled)
            }
            await checkin(lease)
            return value
        } catch {
            // A failed statement leaves the transaction aborted: ROLLBACK brings the connection
            // back, when it is still there. A closed or doubtful one is thrown away.
            if watch.isRunning, !lease.connection.isClosed,
                (try? await transaction.run("ROLLBACK")) != nil
            {
                await checkin(lease)
            } else {
                Self.closeQuietly(lease)
            }
            throw error
        }
    }
}
