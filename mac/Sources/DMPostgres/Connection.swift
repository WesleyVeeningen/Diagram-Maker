import Foundation
import PostgresNIO

// An open database, in memory only (port of server/src/connections.ts). The password lives in
// this object's configuration for as long as the connection is open, and is never written,
// logged or handed back. PostgresNIO has no fallbacks of its own (no PGPASSWORD, no ~/.pgpass),
// so a password only ever goes to the login it was typed for.

/// The driver logs nothing at all: a log line could carry a query or a server message, and
/// nothing typed into the connect sheet may end up in a log.
let silentLogger: Logger = {
    var logger = Logger(label: "app.diagrammaker.postgres")
    logger.logLevel = .critical
    return logger
}()

/// One login to one database, with a few connections behind it so a lookup in the browser and
/// an extract don't wait for each other. Every statement runs read-only (see ReadOnly.swift).
public actor DatabaseConnection {
    /// Everything about the login but its password
    public nonisolated let login: DatabaseLogin
    public nonisolated let limits: PostgresLimits
    /// Holds the password, so it is never handed out
    nonisolated let configuration: PostgresConnection.Configuration
    /// Strings that must never reach a message: for `redact`
    nonisolated let secrets: [String]

    private var idle: [(lease: Lease, since: ContinuousClock.Instant)] = []
    private var nextID = 0
    private var isClosed = false
    private var sweepScheduled = false

    /// Idle connections kept for the next statement
    private static let keepIdle = 2
    /// An idle connection is closed after this, as on the web: a document left open doesn't hold
    /// backends, and a firewall may have dropped the socket without telling anyone
    private static let maxIdle: Duration = .seconds(60)

    /// Opens a connection and checks that the database answers. The connect sheet calls this;
    /// every failure is a `DatabaseError` whose message repeats nothing that was typed.
    public static func open(
        _ login: DatabaseLogin, password: Password, limits: PostgresLimits = .standard
    ) async throws -> DatabaseConnection {
        let database = try DatabaseConnection(login, password: password, limits: limits)
        // The first connection is the check: it signs in and asks for its process id
        let lease = try await database.checkout()
        await database.checkin(lease)
        return database
    }

    init(_ login: DatabaseLogin, password: Password, limits: PostgresLimits) throws {
        try Self.validate(login)
        self.login = login
        self.limits = limits
        var configuration = PostgresConnection.Configuration(
            host: Self.address(login.host), port: login.port, username: login.user,
            // Nil, not "": an empty field means no password
            password: password.isEmpty ? nil : password.revealed, database: login.database,
            tls: try Self.tls(login.sslMode))
        configuration.options.connectTimeout = .milliseconds(
            Int64(limits.connectTimeout.wholeMilliseconds))
        // Only a name the server's activity view shows. Read-only and the timeout are set per
        // transaction (ReadOnly.swift), as on the web: a pooler such as PgBouncer refuses a
        // connection whose startup packet carries settings it doesn't track.
        configuration.options.additionalStartupParameters = [("application_name", "diagram-maker")]
        self.configuration = configuration
        // Everything typed into the sheet: Postgres' messages may name the role or the
        // database. A query error repeats Postgres' message only when every one of them can be
        // blanked out of it (Errors.swift).
        secrets = [password.revealed, login.user, login.database, login.host].filter {
            !$0.isEmpty
        }
    }

    /// `[::1]` as a URL writes it -> `::1`, which the resolver takes
    static func address(_ host: String) -> String {
        guard host.hasPrefix("["), host.hasSuffix("]"), host.count > 2 else { return host }
        return String(host.dropFirst().dropLast())
    }

    /// The fields the sheet checks too, checked again here. The messages name the field, never
    /// its value.
    static func validate(_ login: DatabaseLogin) throws(DatabaseError) {
        let fields = [login.host, login.database, login.user]
        if fields.contains(where: { $0.contains("\0") }) {
            throw DatabaseError(.badRequest, "A field contains a character Postgres can't take")
        }
        if login.host.trimmingCharacters(in: .whitespaces).isEmpty {
            throw DatabaseError(.badRequest, "Enter the database host")
        }
        if !(1...65535).contains(login.port) {
            throw DatabaseError(.badRequest, "The port must be a number from 1 to 65535")
        }
        if login.database.isEmpty { throw DatabaseError(.badRequest, "Enter the database name") }
        if login.user.isEmpty { throw DatabaseError(.badRequest, "Enter the user name") }
    }

    /// The modes mean what they mean in libpq. `prefer` and `require` encrypt without checking
    /// the certificate (the sheet says so). `verify-full` checks the chain against the system's
    /// trusted roots (a private CA trusted in Keychain Access counts) and the host name, or the
    /// IP address, against the certificate.
    static func tls(_ mode: SSLMode) throws -> PostgresConnection.Configuration.TLS {
        var tls = TLSConfiguration.makeClientConfiguration()
        tls.minimumTLSVersion = .tlsv12
        switch mode {
        case .disable:
            return .disable
        case .prefer, .require:
            tls.certificateVerification = .none
            let context = try NIOSSLContext(configuration: tls)
            return mode == .prefer ? .prefer(context) : .require(context)
        case .verifyFull:
            tls.certificateVerification = .fullVerification
            return .require(try NIOSSLContext(configuration: tls))
        }
    }

    // MARK: The connections

    /// A connection of its own for one transaction: an idle one, else a new one
    func checkout() async throws -> Lease {
        guard !isClosed else {
            throw DatabaseError(.connectFailed, "This connection is closed. Connect again.")
        }
        let now = ContinuousClock.now
        while let entry = idle.popLast() {
            if !entry.lease.connection.isClosed, now - entry.since < Self.maxIdle {
                return entry.lease
            }
            Self.closeQuietly(entry.lease)
        }
        nextID += 1
        return try await Self.connect(configuration, id: nextID, timeout: limits.connectTimeout)
    }

    /// A transaction finished cleanly: keep the connection for the next one
    func checkin(_ lease: Lease) {
        if isClosed || lease.connection.isClosed || idle.count >= Self.keepIdle {
            Self.closeQuietly(lease)
        } else {
            idle.append((lease, .now))
            scheduleSweep()
        }
    }

    /// Closes the idle connections that waited `maxIdle`, once they have
    private func scheduleSweep() {
        guard !sweepScheduled else { return }
        sweepScheduled = true
        Task { [weak self] in
            try? await Task.sleep(for: Self.maxIdle)
            await self?.sweep()
        }
    }

    private func sweep() {
        sweepScheduled = false
        let now = ContinuousClock.now
        for entry in idle where now - entry.since >= Self.maxIdle { Self.closeQuietly(entry.lease) }
        idle.removeAll { now - $0.since >= Self.maxIdle }
        if !idle.isEmpty { scheduleSweep() }
    }

    /// Closes every connection. Later calls throw; a transaction still running ends on its own.
    public func close() {
        isClosed = true
        for entry in idle { Self.closeQuietly(entry.lease) }
        idle = []
    }

    deinit {
        for entry in idle { Self.closeQuietly(entry.lease) }
    }

    nonisolated static func closeQuietly(_ lease: Lease) {
        lease.connection.closeNow()
    }

    /// Signs in and asks for the backend's process id, which `cancelBackend` needs. Both under
    /// the connect timeout: a server that accepts the socket and then never answers doesn't hold
    /// the sheet.
    static func connect(
        _ configuration: PostgresConnection.Configuration, id: Int, timeout: Duration
    ) async throws -> Lease {
        do {
            // A connection that opens after the deadline is closed, not left behind
            let discard: @Sendable (PostgresConnection) -> Void = { $0.closeNow() }
            let connection = try await withDeadline(timeout, discard: discard) {
                // POSIX sockets, not Network.framework (PostgresNIO's default on the Mac): a
                // refused port or an unknown host fails at once instead of waiting for the
                // network to change until the timeout
                let connection = try await PostgresConnection.connect(
                    on: MultiThreadedEventLoopGroup.singleton.any(),
                    configuration: configuration, id: id, logger: silentLogger)
                // Opened just as the deadline passed: nobody will use it
                if Task.isCancelled { connection.closeNow() }
                return connection
            }
            do {
                let watch = ConnectionWatch(connection)
                var pid: Int32?
                try await watch.statement(deadline: timeout) {
                    let rows = try await connection.query(
                        "SELECT pg_catalog.pg_backend_pid()", logger: silentLogger)
                    for try await row in rows { pid = try row.decode(Int32.self) }
                }
                guard let pid else {
                    throw DatabaseError(
                        .connectFailed, "The database didn't answer the way Postgres does")
                }
                return Lease(connection: connection, pid: pid)
            } catch {
                connection.closeNow()
                throw error
            }
        } catch {
            throw connectError(error)
        }
    }

    /// Stops a statement in Postgres when the app gave up on it (a cancelled extract), the way
    /// the web server calls `pg_cancel_backend`: from a short connection of its own, with the
    /// same login. Best effort; `statement_timeout` stops it anyway.
    nonisolated func cancelBackend(_ pid: Int32) {
        let configuration = configuration
        let timeout = limits.connectTimeout
        Task {
            guard let lease = try? await Self.connect(configuration, id: -1, timeout: timeout)
            else { return }
            let watch = ConnectionWatch(lease.connection)
            _ = try? await watch.statement(deadline: timeout) {
                try await lease.connection.query(
                    "SELECT pg_catalog.pg_cancel_backend(\(pid))", logger: silentLogger)
            }
            Self.closeQuietly(lease)
        }
    }
}

/// A connection prints and dumps as a mask, like `Password`: it holds the password, for the
/// driver and for `redact`, which `dump`, a debugger or a log must never show
extension DatabaseConnection: CustomStringConvertible, CustomDebugStringConvertible,
    CustomReflectable
{
    public nonisolated var description: String { "DatabaseConnection(••••••)" }
    public nonisolated var debugDescription: String { description }
    public nonisolated var customMirror: Mirror {
        Mirror(self, children: [], displayStyle: .class)
    }
}

/// A connection one transaction has to itself
struct Lease: Sendable {
    let connection: PostgresConnection
    /// Its backend's process id, for `pg_cancel_backend`
    let pid: Int32
}

/// Runs `body`, or throws a connect timeout once `duration` has passed (cancelling `body`). A
/// result that arrives after the timeout won is handed to `discard`: a connection that opened
/// just then would be left open otherwise.
func withDeadline<T: Sendable>(
    _ duration: Duration, discard: @escaping @Sendable (T) -> Void = { _ in },
    _ body: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await body() }
        group.addTask {
            try await Task.sleep(for: duration)
            throw DatabaseError(.connectFailed, "Connecting to the database timed out")
        }
        do {
            guard let first = try await group.next() else { throw CancellationError() }
            group.cancelAll()
            return first
        } catch {
            group.cancelAll()
            while let late = try? await group.next() { discard(late) }
            throw error
        }
    }
}

extension PostgresConnection {
    /// Closes without waiting for it: the future-returning `close()`, callable from anywhere,
    /// including a cancellation handler
    func closeNow() {
        let closing: EventLoopFuture<Void> = close()
        // Kept alive until the socket is closed: the channel closes on its own thread, and
        // PostgresNIO checks in `deinit` that it did
        closing.whenComplete { _ in withExtendedLifetime(self) {} }
    }
}
