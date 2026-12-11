import CDuckDB
import Foundation

// Rows into a table through DuckDB's appender (docs/mac/architecture.md §6.1, §6.3). The values
// arrive typed and are written straight into the table: no SQL text is built from them, so a
// value from another database can never be read as SQL. A server extract (#104) streams its
// rows in through here, batch by batch.

/// The DuckDB type of a column the appender writes
public enum AppendType: String, Hashable, Sendable {
    case boolean = "BOOLEAN"
    case integer = "INTEGER"
    case bigint = "BIGINT"
    case double = "DOUBLE"
    case date = "DATE"
    case timestamp = "TIMESTAMP"
    case varchar = "VARCHAR"
}

/// One column of a batch: every value typed, nil for NULL
public enum AppendColumn: Sendable {
    case boolean([Bool?])
    case integer([Int32?])
    case bigint([Int64?])
    case double([Double?])
    /// Days since 1970-01-01
    case date([Int32?])
    /// Microseconds since 1970-01-01 00:00, UTC
    case timestamp([Int64?])
    case varchar([String?])

    public var count: Int {
        switch self {
        case .boolean(let values): values.count
        case .integer(let values): values.count
        case .bigint(let values): values.count
        case .double(let values): values.count
        case .date(let values): values.count
        case .timestamp(let values): values.count
        case .varchar(let values): values.count
        }
    }
}

/// Rows to append, by column, in the table's column order
public struct AppendBatch: Sendable {
    public let columns: [AppendColumn]
    public let rowCount: Int

    /// Every column must have the same number of values
    public init(_ columns: [AppendColumn]) throws(DuckDBError) {
        let count = columns.first?.count ?? 0
        guard columns.allSatisfy({ $0.count == count }) else {
            throw .query("Every column of a batch must have the same number of rows")
        }
        self.columns = columns
        self.rowCount = count
    }
}

/// The C appender, owned: created on one connection, flushed or dropped, and destroyed once
struct DuckAppender: ~Copyable {
    var handle: duckdb_appender?

    init(connection: borrowing DuckConnection, table: String) throws(DuckDBError) {
        let state = duckdb_appender_create(connection.handle, nil, table, &handle)
        guard state == DuckDBSuccess else { throw .query(errorMessage) }
    }

    var errorMessage: String {
        var data: duckdb_error_data? = duckdb_appender_error_data(handle)
        defer { duckdb_destroy_error_data(&data) }
        return duckdb_error_data_message(data).map { String(cString: $0) }
            ?? "The appender failed"
    }

    /// Writes every row of the batch, then flushes it into the table in one commit. After an
    /// error part of the batch may still reach the table, since destroying an appender flushes
    /// what it holds: write into a table that is dropped when a write fails, as an extract's
    /// staging table is.
    mutating func append(_ batch: AppendBatch) throws(DuckDBError) {
        for row in 0..<batch.rowCount {
            for column in batch.columns {
                guard appendValue(column, row) == DuckDBSuccess else { throw .query(errorMessage) }
            }
            guard duckdb_appender_end_row(handle) == DuckDBSuccess else {
                throw .query(errorMessage)
            }
        }
        guard duckdb_appender_flush(handle) == DuckDBSuccess else { throw .query(errorMessage) }
    }

    private func appendValue(_ column: AppendColumn, _ row: Int) -> duckdb_state {
        switch column {
        case .boolean(let values):
            return values[row].map { duckdb_append_bool(handle, $0) } ?? duckdb_append_null(handle)
        case .integer(let values):
            return values[row].map { duckdb_append_int32(handle, $0) } ?? duckdb_append_null(handle)
        case .bigint(let values):
            return values[row].map { duckdb_append_int64(handle, $0) } ?? duckdb_append_null(handle)
        case .double(let values):
            return values[row].map { duckdb_append_double(handle, $0) }
                ?? duckdb_append_null(handle)
        case .date(let values):
            return values[row].map { duckdb_append_date(handle, duckdb_date(days: $0)) }
                ?? duckdb_append_null(handle)
        case .timestamp(let values):
            return values[row].map { duckdb_append_timestamp(handle, duckdb_timestamp(micros: $0)) }
                ?? duckdb_append_null(handle)
        case .varchar(let values):
            guard var text = values[row] else { return duckdb_append_null(handle) }
            if text.isEmpty { return duckdb_append_varchar_length(handle, "", 0) }
            return text.withUTF8 { bytes in
                bytes.withMemoryRebound(to: CChar.self) { chars in
                    duckdb_append_varchar_length(handle, chars.baseAddress, idx_t(chars.count))
                }
            }
        }
    }

    deinit {
        var handle = handle
        duckdb_appender_destroy(&handle)
    }
}

extension DuckDBEngine {
    /// Appends a batch to an existing table, through DuckDB's appender, in one commit. The table
    /// name is plain (not quoted) and in the main schema; the columns must match its columns in
    /// order and type.
    public func append(_ batch: AppendBatch, to table: String) async throws {
        try Task.checkCancellation()
        guard batch.rowCount > 0 else { return }
        try await appendOnLeastBusy(batch, to: table)
    }
}
