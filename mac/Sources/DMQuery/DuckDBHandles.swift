import CDuckDB

// Thin owners of the C handles. Each is `~Copyable` and frees itself, so a handle can't leak
// or be freed twice, and the compiler stops a copy that outlives it.

/// Copies a C string the caller does not own
private func text(_ pointer: UnsafePointer<CChar>?) -> String {
    pointer.map { String(cString: $0) } ?? ""
}

struct DuckConfig: ~Copyable {
    var handle: duckdb_config?

    init(_ settings: [(name: String, value: String)]) throws(DuckDBError) {
        guard duckdb_create_config(&handle) == DuckDBSuccess else {
            throw .openFailed("could not create the configuration")
        }
        for (name, value) in settings
        where duckdb_set_config(handle, name, value) != DuckDBSuccess {
            throw .openFailed("the setting \(name) = \(value) was refused")
        }
    }

    deinit {
        var handle = handle
        duckdb_destroy_config(&handle)
    }
}

struct DuckDatabase: ~Copyable {
    var handle: duckdb_database?

    /// An in-memory database
    init(config: borrowing DuckConfig) throws(DuckDBError) {
        var failure: UnsafeMutablePointer<CChar>?
        let state = duckdb_open_ext(nil, &handle, config.handle, &failure)
        defer { duckdb_free(failure) }
        guard state == DuckDBSuccess else { throw .openFailed(text(failure)) }
    }

    deinit {
        var handle = handle
        duckdb_close(&handle)
    }
}

/// The part of a connection other threads may touch: `duckdb_interrupt` is the one call DuckDB
/// documents as safe from any thread while a query runs.
struct InterruptHandle: @unchecked Sendable {
    let connection: duckdb_connection?

    func interrupt() { duckdb_interrupt(connection) }
}

struct DuckConnection: ~Copyable {
    var handle: duckdb_connection?

    init(database: borrowing DuckDatabase) throws(DuckDBError) {
        guard duckdb_connect(database.handle, &handle) == DuckDBSuccess else {
            throw .openFailed("could not open a connection")
        }
    }

    var interruptHandle: InterruptHandle { InterruptHandle(connection: handle) }

    /// Runs one statement. A failure becomes `DuckDBError.query` with DuckDB's message.
    func query(_ sql: String) throws(DuckDBError) -> DuckResult {
        var result = DuckResult()
        if duckdb_query(handle, sql, &result.handle) != DuckDBSuccess {
            throw .query(text(duckdb_result_error(&result.handle)))
        }
        return result
    }

    deinit {
        var handle = handle
        duckdb_disconnect(&handle)
    }
}

struct DuckResult: ~Copyable {
    var handle = duckdb_result()

    var columnCount: Int { mutating get { Int(duckdb_column_count(&handle)) } }

    mutating func columnName(_ index: Int) -> String {
        text(duckdb_column_name(&handle, idx_t(index)))
    }

    mutating func columnType(_ index: Int) -> duckdb_type {
        duckdb_column_type(&handle, idx_t(index))
    }

    /// DECIMAL width, scale and the integer type that stores it
    mutating func decimalInfo(_ index: Int) -> (width: Int, scale: Int, storage: duckdb_type) {
        var logical: duckdb_logical_type? = duckdb_column_logical_type(&handle, idx_t(index))
        defer { duckdb_destroy_logical_type(&logical) }
        return (
            Int(duckdb_decimal_width(logical)), Int(duckdb_decimal_scale(logical)),
            duckdb_decimal_internal_type(logical)
        )
    }

    /// The next block of rows (up to 2048), or nil when the result is used up
    mutating func nextChunk() -> DuckChunk? {
        guard let chunk = duckdb_fetch_chunk(handle) else { return nil }
        return DuckChunk(handle: chunk)
    }

    deinit {
        var handle = handle
        duckdb_destroy_result(&handle)
    }
}

struct DuckChunk: ~Copyable {
    var handle: duckdb_data_chunk?

    var rowCount: Int { Int(duckdb_data_chunk_get_size(handle)) }

    /// Raw pointers to one column's values and validity mask (nil when every row is valid).
    /// They live as long as the chunk.
    func vector(_ column: Int) -> (
        data: UnsafeMutableRawPointer, validity: UnsafeMutablePointer<UInt64>?
    ) {
        let vector = duckdb_data_chunk_get_vector(handle, idx_t(column))
        return (duckdb_vector_get_data(vector)!, duckdb_vector_get_validity(vector))
    }

    deinit {
        var handle = handle
        duckdb_destroy_data_chunk(&handle)
    }
}
