import DMCompiler

/// One DuckDB run per query for every view of the workbook (port of src/ui/dashboard/queryCache.ts).
/// Tiles that ask for the same SQL on the same data (the same sheet twice on a dashboard, a sheet
/// and its tile, two sheets that compile alike) wait for one run, and its rows go into the result
/// cache for the next view that asks.
///
/// Every view waits on its own: a view that stops waiting (a newer revision took over) gets a
/// `CancellationError` at once, and the run itself is only cancelled once nobody waits for it.
/// A cancelled run that settles late never removes the run that replaced it.
final class SharedQueries {
    typealias Key = ResultCache.Key

    private final class Running {
        var task: Task<Void, Never>?
        var waiters: [Int: CheckedContinuation<MarkTable, any Error>] = [:]
        var cancelled = false
    }

    private var running: [Key: Running] = [:]
    private var nextWaiter = 0
    /// Runs that really went to DuckDB, for the tests
    private(set) var runs = 0

    /// The rows for `key`: from a run already going, or from a new one made by `run`. `remember`
    /// gets the rows of a run that finished without being cancelled.
    func table(
        for key: Key, run: @escaping () async throws -> MarkTable,
        remember: @escaping (MarkTable) -> Void
    ) async throws -> MarkTable {
        try Task.checkCancellation()
        let entry = running[key] ?? start(key, run: run, remember: remember)
        nextWaiter += 1
        let waiter = nextWaiter
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                // Cancelled between the check above and here: leave at once
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    abandonIfUnwanted(key, entry)
                    return
                }
                entry.waiters[waiter] = continuation
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.leave(key, entry, waiter) }
        }
    }

    private func start(
        _ key: Key, run: @escaping () async throws -> MarkTable,
        remember: @escaping (MarkTable) -> Void
    ) -> Running {
        let entry = Running()
        runs += 1
        running[key] = entry
        entry.task = Task { [weak self] in
            let result: Result<MarkTable, any Error>
            do { result = .success(try await run()) } catch { result = .failure(error) }
            if case .success(let table) = result, !entry.cancelled { remember(table) }
            self?.finish(key, entry, result)
        }
        return entry
    }

    private func finish(_ key: Key, _ entry: Running, _ result: Result<MarkTable, any Error>) {
        forget(key, entry)
        let waiters = entry.waiters.values
        entry.waiters.removeAll()
        for waiter in waiters { waiter.resume(with: result) }
    }

    /// One view stopped waiting. The last one out stops DuckDB too, and the next ask for this SQL
    /// starts a fresh run instead of joining the cancelled one.
    private func leave(_ key: Key, _ entry: Running, _ waiter: Int) {
        guard let continuation = entry.waiters.removeValue(forKey: waiter) else { return }
        continuation.resume(throwing: CancellationError())
        abandonIfUnwanted(key, entry)
    }

    private func abandonIfUnwanted(_ key: Key, _ entry: Running) {
        guard entry.waiters.isEmpty, !entry.cancelled, entry.task != nil else { return }
        entry.cancelled = true
        entry.task?.cancel()
        forget(key, entry)
    }

    /// Only this run: a cancelled run settling late must not drop the run that replaced it
    private func forget(_ key: Key, _ entry: Running) {
        if running[key] === entry { running[key] = nil }
    }

    /// Queries waiting for DuckDB right now
    var inFlight: Int { running.count }
}
