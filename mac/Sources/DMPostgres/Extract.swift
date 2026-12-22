import DMCore
import DMQuery
import DMSpec
import Foundation
import PostgresNIO
import Synchronization

// Extract mode (docs/mac/architecture.md §6.3): a database table is read once into DuckDB and
// then behaves exactly like a file. Rows stream from a cursor into DuckDB's appender, one FETCH
// at a time; the next FETCH is only sent once the last batch is in DuckDB, so a slow write slows
// the read down instead of filling memory. The extract stops at the row cap, can be cancelled at
// any point, and only then replaces the table a sheet reads: a failed refresh leaves the old
// extract in place.

/// A database table to open
public struct DatabaseTableRequest: Hashable, Sendable {
    public var schema: String
    public var table: String
    /// What the workbook records. Live queries are #110: until then a live source from the web
    /// app reads an extract too, and keeps its mode.
    public var mode: ServerMode
    /// The first rows only (a sample); nil for the whole table, up to the cap
    public var rowLimit: Int?

    public init(schema: String, table: String, mode: ServerMode = .extract, rowLimit: Int? = nil) {
        self.schema = schema
        self.table = table
        self.mode = mode
        self.rowLimit = rowLimit
    }

    /// What a workbook's server source reads: its table, in its mode, every row up to the cap
    /// (the workbook keeps no row limit, so Refresh reads the whole table, as on the web)
    public init(_ connection: ServerConnection) {
        let (schema, table) = parseTableRef(connection.table.string)
        self.init(schema: schema, table: table, mode: connection.mode)
    }
}

/// The cursor every extract reads through
private let cursorName = "dm_cursor"

/// SELECT of every column, in table order, quoted from the catalog and cast to the type its
/// plan reads (`extractSql` in server/src/run.ts)
func extractSQL(_ table: ResolvedTable, plans: [ColumnPlan], maxRows: Int) throws(DatabaseError)
    -> String
{
    var columns: [String] = []
    for (column, plan) in zip(table.columns, plans) {
        columns.append("CAST(\(try quotePG(column.name)) AS \(plan.wireType))")
    }
    let list = columns.isEmpty ? "CAST(NULL AS pg_catalog.text)" : columns.joined(separator: ", ")
    let from = "\(try quotePG(table.schema)).\(try quotePG(table.name))"
    return "SELECT \(list) FROM \(from) LIMIT \(max(0, maxRows))"
}

extension DatabaseConnection {
    /// Streams a table, batch by batch, into `sink`. Each batch is one FETCH; the next one waits
    /// for `sink`. Returns the number of rows.
    ///
    /// - Parameters:
    ///   - maxRows: rows at most (the `LIMIT` of the query)
    ///   - chunkRows: most rows in one FETCH
    ///   - maxBatchBytes: a FETCH holding more than this fails
    @concurrent nonisolated func streamExtract(
        _ table: ResolvedTable, maxRows: Int, chunkRows: Int = 10_000,
        maxBatchBytes: Int = ChunkSizer.maxBatchBytes,
        into sink: @Sendable (AppendBatch) async throws -> Void
    ) async throws -> Int {
        let plans =
            table.columns.isEmpty ? [.text] : table.columns.map { ColumnPlan(typeOid: $0.typeOid) }
        let sql = try extractSQL(table, plans: plans, maxRows: maxRows)
        return try await readOnly(timeout: limits.extractTimeout) { transaction in
            try await transaction.run(
                PostgresQuery(unsafeSQL: "DECLARE \(cursorName) NO SCROLL CURSOR FOR \(sql)"))
            var sizer = ChunkSizer(maxRows: chunkRows)
            var total = 0
            while total < maxRows {
                try Task.checkCancellation()
                let want = sizer.next(left: maxRows - total)
                var builders = plans.map(ColumnBuilder.init)
                var received = 0
                var batchBytes = 0
                try await transaction.forEachRow(
                    PostgresQuery(unsafeSQL: "FETCH FORWARD \(want) FROM \(cursorName)")
                ) { row in
                    var bytes = 0
                    for (index, cell) in row.enumerated() where index < builders.count {
                        bytes += try builders[index].append(cell.bytes)
                    }
                    sizer.weigh(rowBytes: bytes)
                    received += 1
                    batchBytes += bytes
                    // A server that answers with more than was asked for, or rows past any
                    // sensible size, would otherwise grow memory until the deadline
                    if received > want {
                        throw DatabaseError(
                            .queryFailed, "The database sent more rows than asked for")
                    }
                    if batchBytes > maxBatchBytes {
                        throw DatabaseError(.queryFailed, "The table's rows are too large to read")
                    }
                }
                if received > 0 { try await sink(try AppendBatch(builders.map { $0.finish() })) }
                total += received
                if received < want { break }
            }
            return total
        }
    }
}

extension DuckDBEngine {
    /// A database table -> a data source, like `loadDataSource` for a file: its rows go into table
    /// `ds_<id>`, view `dsv_<id>` sits on top, and the fields are inferred the same way. With
    /// `existing` (a reopened workbook, Refresh) the source keeps its id, name and the user's
    /// field edits.
    ///
    /// The rows are read into a table of their own first. Only when every row is in does it
    /// replace `ds_<id>`, so a failed or cancelled refresh leaves the last extract as it was.
    /// From then on the swap and the new view run to the end even if the task is cancelled:
    /// stopping between them would leave neither the old extract nor a view.
    ///
    /// - Parameter onBatch: called after each batch is in DuckDB, with the rows so far
    @concurrent public func loadDatabaseTable(
        _ request: DatabaseTableRequest, from database: DatabaseConnection,
        existing: DataSource? = nil, onBatch: (@Sendable (Int) -> Void)? = nil
    ) async throws -> DataSource {
        let table = try await database.resolveTable(schema: request.schema, table: request.table)
        let id = existing?.id ?? idFromFileName(request.table)
        let maxRows = min(request.rowLimit ?? .max, database.limits.extractMaxRows)
        guard maxRows > 0 else {
            throw DatabaseError(.badRequest, "The row limit must be a whole number above 0")
        }

        // Columns named and typed from the catalog. DuckDB's quoting, as everywhere in DMQuery.
        let plans =
            table.columns.isEmpty
            ? [ColumnPlan.text] : table.columns.map { ColumnPlan(typeOid: $0.typeOid) }
        let names = table.columns.isEmpty ? ["$none"] : table.columns.map(\.name)
        let staging =
            "dm_extract_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let columns = zip(names, plans).map { "\(quoteIdent($0)) \($1.appendType.rawValue)" }
        _ = try await run(
            "CREATE TABLE \(quoteIdent(staging)) (\(columns.joined(separator: ", ")))")

        do {
            let rows = Counter()
            _ = try await database.streamExtract(table, maxRows: maxRows) { batch in
                try await self.append(batch, to: staging)
                onBatch?(rows.add(batch.rowCount))
            }
        } catch {
            // In a task of its own: a cancelled task's statements are refused before they start
            let engine = self
            await Task { _ = try? await engine.run("DROP TABLE IF EXISTS \(quoteIdent(staging))") }
                .value
            throw error
        }

        // Only a reference: host:port, database, table and mode. Never a user or a password. A
        // source read again keeps the one its workbook has, as written (the web may have saved a
        // server without its port), so opening and saving gives the same workbook back.
        let connection: ServerConnection
        if case .server(let previous)? = existing?.connection {
            connection = previous
        } else {
            connection = ServerConnection(
                server: JSString(database.login.server),
                database: JSString(database.login.database),
                table: JSString(tableRef(schema: table.schema, table: table.name)),
                mode: request.mode)
        }
        var options = TableSourceOptions(
            id: id,
            name: existing?.name ?? JSString(prettyName(idFromFileName(request.table).string)),
            connection: .server(connection), existing: existing)
        // As on the web: an extract guesses the type of text columns like a file; a live source's
        // fields keep the database's types
        options.inferText = connection.mode == .extract
        // A task of its own, which the caller's cancel doesn't reach
        let engine = self
        return try await Task {
            _ = try await engine.run("DROP VIEW IF EXISTS \(viewName(id))")
            _ = try await engine.run("DROP TABLE IF EXISTS \(tableName(id))")
            _ = try await engine.run(
                "ALTER TABLE \(quoteIdent(staging)) RENAME TO \(tableName(id))")
            return try await engine.dataSourceFromTable(options)
        }.value
    }
}

/// Rows appended so far, from the sink's task
private final class Counter: Sendable {
    private let value = Mutex(0)

    func add(_ rows: Int) -> Int {
        value.withLock { value in
            value += rows
            return value
        }
    }
}
