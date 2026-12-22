import Foundation
import Synchronization

/// The query engine every other module talks to.
public protocol QueryEngine: Sendable {
    /// Runs one statement. Cancelling the task interrupts the query. `tag` shows up in timing
    /// logs, like `sheet1:marks`.
    func run(_ sql: String, tag: String?) async throws -> QueryResult
}

extension QueryEngine {
    public func run(_ sql: String) async throws -> QueryResult {
        try await run(sql, tag: nil)
    }
}

/// One DuckDB per document: in memory, with a private working folder, and a few connections so
/// the sheets of a dashboard can query in parallel (docs/mac/architecture.md §6.1).
///
/// Before `init` returns, DuckDB is locked to that folder: `allowed_directories` is the folder,
/// `enable_external_access` is off and the configuration is locked. Nothing a workbook says
/// can then read the user's disk or the network (risk R11).
public final class DuckDBEngine: QueryEngine {
    /// Where files for this engine live: clones of the files the user opened, spill files and
    /// Parquet written for export. Nothing else is readable.
    public let workingFolder: URL

    private let ownsFolder: Bool
    private let database: DuckDatabase
    private let workers: [ConnectionWorker]

    private struct Flight {
        let id: UInt64
        let task: Task<QueryResult, any Error>
        var waiters: Int
    }

    private struct State {
        var closed = false
        var nextFlightID: UInt64 = 0
        var inFlight: [String: Flight] = [:]
        /// Statements sent to each connection and not finished
        var load: [Int]
    }

    private let state: Mutex<State>

    /// - Parameters:
    ///   - workingFolder: a folder this engine may use. By default a new private folder in the
    ///     temporary directory, removed again by `close()`.
    ///   - connections: how many statements can run at the same time
    public init(workingFolder: URL? = nil, connections: Int = 4) throws {
        let folder = try Self.prepareFolder(workingFolder)
        self.workingFolder = folder
        ownsFolder = workingFolder == nil
        let count = max(1, connections)
        do {
            let config = try DuckConfig([])
            let database = try DuckDatabase(config: config)
            let workers = try (0..<count).map {
                try ConnectionWorker(database: database, label: "DMQuery.connection.\($0)")
            }
            try Self.lockDown(database, folder: folder)
            self.workers = workers
            self.database = database
        } catch {
            if workingFolder == nil { try? FileManager.default.removeItem(at: folder) }
            throw error
        }
        state = Mutex(State(load: Array(repeating: 0, count: count)))
    }

    deinit {
        if ownsFolder { try? FileManager.default.removeItem(at: workingFolder) }
    }

    private static func prepareFolder(_ requested: URL?) throws -> URL {
        let folder =
            requested
            ?? FileManager.default.temporaryDirectory
            .appendingPathComponent("DiagramMaker-\(UUID().uuidString)", isDirectory: true)
        do {
            try FileManager.default.createDirectory(
                at: folder, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            // DuckDB compares paths as text, so give it the real one (/var is /private/var)
            return folder.resolvingSymlinksInPath()
        } catch {
            throw DuckDBError.file("Could not create \(folder.path): \(error.localizedDescription)")
        }
    }

    /// The very first SQL: spill into the folder, allow only the folder, close everything else.
    /// Runs before `init` returns, so no workbook-derived SQL ever sees an open engine.
    private static func lockDown(_ database: borrowing DuckDatabase, folder: URL) throws {
        let allowed = folder.path.hasSuffix("/") ? folder.path : folder.path + "/"
        let spill = folder.appendingPathComponent("spill", isDirectory: true).path
        let statements = [
            "SET temp_directory = \(quoteString(spill))",
            "SET autoinstall_known_extensions = false",
            "SET autoload_known_extensions = false",
            "SET allowed_directories = [\(quoteString(allowed))]",
            "SET enable_external_access = false",
            // With the configuration locked, SQL can't turn any of this back on
            "SET lock_configuration = true",
        ]
        let setup = try DuckConnection(database: database)
        for statement in statements { _ = try setup.query(statement) }
    }

    // MARK: Running queries

    /// Runs one statement and returns its rows as columns. The same SQL already in flight
    /// shares one result. Cancelling this task cancels the query once no other caller is
    /// waiting for it.
    public func run(_ sql: String, tag: String? = nil) async throws -> QueryResult {
        try Task.checkCancellation()
        let (id, task) = try join(sql)
        let result = try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            leave(sql, flight: id)
        }
        // This caller was cancelled but others kept the query going: its answer is a cancel
        try Task.checkCancellation()
        return result
    }

    private func join(_ sql: String) throws -> (UInt64, Task<QueryResult, any Error>) {
        try state.withLock { state in
            if state.closed { throw DuckDBError.closed }
            if var flight = state.inFlight[sql] {
                flight.waiters += 1
                state.inFlight[sql] = flight
                return (flight.id, flight.task)
            }
            state.nextFlightID += 1
            let id = state.nextFlightID
            let task = Task { [self] in
                defer { finishFlight(sql, flight: id) }
                return try await execute(sql)
            }
            state.inFlight[sql] = Flight(id: id, task: task, waiters: 1)
            return (id, task)
        }
    }

    private func finishFlight(_ sql: String, flight id: UInt64) {
        state.withLock { state in
            if state.inFlight[sql]?.id == id { state.inFlight[sql] = nil }
        }
    }

    /// A caller stopped waiting. The last one out stops the query.
    private func leave(_ sql: String, flight id: UInt64) {
        let task: Task<QueryResult, any Error>? = state.withLock { state in
            guard var flight = state.inFlight[sql], flight.id == id else { return nil }
            flight.waiters -= 1
            guard flight.waiters == 0 else {
                state.inFlight[sql] = flight
                return nil
            }
            state.inFlight[sql] = nil
            return flight.task
        }
        task?.cancel()
    }

    private func execute(_ sql: String) async throws -> QueryResult {
        let index = state.withLock { state -> Int in
            let index = state.load.indices.min { state.load[$0] < state.load[$1] } ?? 0
            state.load[index] += 1
            return index
        }
        defer { state.withLock { $0.load[index] -= 1 } }

        let worker = workers[index]
        let gate = CancelGate()
        return try await withTaskCancellationHandler {
            try await worker.run(sql, gate: gate)
        } onCancel: {
            gate.cancel(worker.interruptHandle)
        }
    }

    /// Appends a batch on the least busy connection (Appender.swift)
    func appendOnLeastBusy(_ batch: AppendBatch, to table: String) async throws {
        let index = try state.withLock { state -> Int in
            if state.closed { throw DuckDBError.closed }
            let index = state.load.indices.min { state.load[$0] < state.load[$1] } ?? 0
            state.load[index] += 1
            return index
        }
        defer { state.withLock { $0.load[index] -= 1 } }
        try await workers[index].append(batch, to: table)
    }

    /// Stops every running query, then removes the working folder (when the engine made it).
    /// Later calls throw `DuckDBError.closed`.
    public func close() async {
        let tasks = state.withLock { state -> [Task<QueryResult, any Error>] in
            state.closed = true
            let tasks = state.inFlight.values.map(\.task)
            state.inFlight = [:]
            return tasks
        }
        for task in tasks { task.cancel() }
        for task in tasks { _ = await task.result }
        if ownsFolder { try? FileManager.default.removeItem(at: workingFolder) }
    }
}
